/** Session-owned Chromium feeding the official Playwright MCP tool client. */

import { createServer, request as httpRequest, type Server } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { BrowserUseProviderName } from '@deepseek-ai/dsh-browser-use/brand';
import { SessionResources } from '@deepseek-ai/dsh-experimental-browser-use-runtime';
import * as McpClient from '@deepseek-ai/dsh-mcp-client';
import { createScope, type Scope } from '@deepseek-ai/dsh-scope';
import type {} from '@deepseek-ai/dsh-browser-use';
import type {} from '@deepseek-ai/dsh-tools';
import type {} from '@deepseek-ai/dsh-system-prompt';
import type { IdentityService } from 'workdsh-contracts';
import { launchManagedChromium, type ManagedChromium } from './managed-chromium.js';
import { launchManagedElectron } from './managed-electron.js';
import { registerBrowserSessionConnection } from './remote.js';
import { browserToolActivity, type BrowserToolActivity } from './tool-activity.js';

/** A rendered view of the same page controlled by the Session's MCP tools. */
export interface BrowserFrame {
  readonly url: string;
  readonly title: string;
  readonly width: number;
  readonly height: number;
  readonly jpegBase64: string;
}

/** Host-only operations. A Remote adapter must resolve the authenticated live Agent first. */
export interface BrowserSessionView {
  available(agent: Agent): boolean;
  active(agent: Agent): boolean;
  revision(agent: Agent): number;
  capture(agent: Agent, signal: AbortSignal): Promise<BrowserFrame>;
  click(agent: Agent, x: number, y: number, signal: AbortSignal): Promise<BrowserFrame>;
  type(agent: Agent, text: string, signal: AbortSignal): Promise<BrowserFrame>;
  press(agent: Agent, key: string, signal: AbortSignal): Promise<BrowserFrame>;
  scroll(agent: Agent, deltaX: number, deltaY: number, signal: AbortSignal): Promise<BrowserFrame>;
  navigate(agent: Agent, url: string, signal: AbortSignal): Promise<BrowserFrame>;
}

declare module '@deepseek-ai/cordis' {
  interface Context { workdshBrowserSession: BrowserSessionView; }
}

export const name = 'workdsh-browser-session';
export const inject = ['browserUse', 'agents', 'tools', 'systemPrompt'];

export interface Config {
  /** Desktop reuses its own Electron Chromium in a private worker process. */
  electronExecutable?: string;
  electronApplication?: string;
  /** Web-only fallback when Desktop's Electron worker is unavailable. */
  executablePath?: string;
  toolCallTimeoutMs?: number;
}

interface BrowserResource {
  ensureBrowser: (signal?: AbortSignal) => Promise<ManagedChromium>;
  started: () => boolean;
  scope: Scope;
  gate: Server;
}

const MCP_NAME = 'workdsh-playwright';
const TOOL_PREFIX = `mcp__${MCP_NAME}__`;
const RESOURCE_TOOLS = new Set(['list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource']);

/** Loopback HTTP gate that launches the Session browser only on its first CDP request. */
async function startLazyCdpGate(ensureBrowser: (signal?: AbortSignal) => Promise<ManagedChromium>): Promise<{ server: Server; endpoint: string }> {
  let boundPort = 0;
  const server = createServer((req, res) => {
    if (req.headers.host !== `127.0.0.1:${boundPort}`) {
      res.writeHead(403, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'forbidden host' }));
      return;
    }
    const controller = new AbortController();
    res.once('close', () => { if (!res.writableEnded) controller.abort(); });
    void ensureBrowser(controller.signal).then(browser => {
      if (controller.signal.aborted) { res.destroy(); return; }
      const target = new URL(browser.endpoint);
      const upstream = httpRequest({
        host: target.hostname,
        port: Number(target.port),
        method: req.method,
        path: req.url,
        headers: { ...req.headers, host: target.host },
      }, answer => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(res);
      });
      upstream.on('error', () => {
        if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'browser worker unavailable' }));
      });
      req.pipe(upstream);
    }).catch(() => {
      if (!res.headersSent) res.writeHead(503, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'browser worker failed to start' }));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      const address = server.address();
      if (!address || typeof address === 'string') { reject(new Error('CDP gate did not bind')); return; }
      boundPort = address.port;
      resolve();
    });
  });
  return { server, endpoint: `http://127.0.0.1:${boundPort}` };
}

/** Register only for future Agent activations; existing sessions keep their original provider. */
export function apply(ctx: Context, config: Config): void {
  if (!config.electronExecutable?.trim() && !config.executablePath?.trim()) {
    throw new Error('workdsh-browser-session: Electron worker or browser executable is required');
  }
  const cli = join(dirname(fileURLToPath(import.meta.resolve('@playwright/mcp/package.json'))), 'cli.js');
  const scrubbedMcpEnv = Object.fromEntries(Object.keys(process.env)
    .filter(key => key.toUpperCase().startsWith('PLAYWRIGHT_MCP_'))
    .map(key => [key, '']));
  let resources!: SessionResources<BrowserResource>;
  const ready = new Set<Agent>();
  const active = new Set<Agent>();
  const revisions = new Map<Agent, number>();
  let identityService: IdentityService | undefined;
  let stopping = false;
  const isBrowserIdentityAllowed = () => {
    if (!identityService) return true;
    try {
      const profile = identityService.profile();
      return profile.organization.kind === 'personal'
        && profile.membership.principalId === profile.principalId
        && profile.membership.organizationId === profile.organization.id
        && profile.membership.state === 'active';
    } catch {
      return false;
    }
  };
  const activity = (agent: Agent, value: BrowserToolActivity) => {
    if (value === 'unchanged') return;
    if (value === 'page') active.add(agent); else active.delete(agent);
    revisions.set(agent, (revisions.get(agent) ?? 0) + 1);
  };

  const view = async (
    agent: Agent,
    signal: AbortSignal,
    action?: (page: import('playwright-core').Page) => Promise<void>,
  ): Promise<BrowserFrame> => {
    if (stopping || !ready.has(agent)) throw new Error(`${MCP_NAME}: Session browser is unavailable`);
    const revision = revisions.get(agent) ?? 0;
    return resources.run(agent, signal, async ({ ensureBrowser }, combined) => {
      combined.throwIfAborted();
      const browser = await ensureBrowser(combined);
      combined.throwIfAborted();
      const page = browser.context.pages().at(-1);
      if (!page || page.isClosed()) throw new Error(`${MCP_NAME}: Session has no browser page`);
      await action?.(page);
      combined.throwIfAborted();
      const viewport = page.viewportSize();
      const jpeg = await page.screenshot({ type: 'jpeg', quality: 65, animations: 'disabled', timeout: 10_000 });
      combined.throwIfAborted();
      if (action && (revisions.get(agent) ?? 0) === revision) activity(agent, 'page');
      return {
        url: page.url(),
        title: await page.title(),
        width: viewport?.width ?? 1280,
        height: viewport?.height ?? 720,
        jpegBase64: jpeg.toString('base64'),
      };
    });
  };
  ctx.provide('workdshBrowserSession', {
    available: agent => !stopping && ready.has(agent) && resources.available(agent),
    active: agent => !stopping && active.has(agent) && resources.available(agent),
    revision: agent => revisions.get(agent) ?? 0,
    capture: (agent, signal) => view(agent, signal),
    click: (agent, x, y, signal) => {
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x > 10_000 || y > 10_000) {
        throw new Error('browser click coordinates are invalid');
      }
      return view(agent, signal, page => page.mouse.click(x, y));
    },
    type: (agent, value, signal) => {
      if (typeof value !== 'string' || value.length > 4_000) throw new Error('browser text input is invalid');
      return view(agent, signal, page => page.keyboard.insertText(value));
    },
    press: (agent, key, signal) => {
      if (!['Enter', 'Tab', 'Backspace', 'Delete', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key)) {
        throw new Error('browser key is invalid');
      }
      return view(agent, signal, page => page.keyboard.press(key));
    },
    scroll: (agent, deltaX, deltaY, signal) => {
      if (!Number.isFinite(deltaX) || !Number.isFinite(deltaY)
        || Math.abs(deltaX) > 10_000 || Math.abs(deltaY) > 10_000) {
        throw new Error('browser scroll deltas are invalid');
      }
      return view(agent, signal, page => page.mouse.wheel(deltaX, deltaY));
    },
    navigate: (agent, value, signal) => {
      let url: URL;
      try { url = new URL(value); }
      catch { throw new Error('browser URL is invalid'); }
      if (!['http:', 'https:'].includes(url.protocol) || value.length > 2_048) {
        throw new Error('browser URL is invalid');
      }
      return view(agent, signal, async page => { await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 20_000 }); });
    },
  } satisfies BrowserSessionView);
  ctx.inject(['connection', 'workdshIdentity'], remote => {
    identityService = (remote as Context & { workdshIdentity: IdentityService }).workdshIdentity;
    remote.effect(() => () => { if (identityService === (remote as Context & { workdshIdentity: IdentityService }).workdshIdentity) identityService = undefined; }, 'workdsh.browserSession.identity');
    registerBrowserSessionConnection(remote);
  });

  ctx.effect(function* () {
    yield ctx.browserUse.register(BrowserUseProviderName(MCP_NAME));
    resources = new SessionResources(ctx, {
      label: MCP_NAME,
      exclusive: false,
      async open(agent, signal) {
        let launched: ManagedChromium | undefined;
        let launching: Promise<ManagedChromium> | undefined;
        let closed = false;
        const lifetime = new AbortController();
        const ensureBrowser = (callSignal?: AbortSignal): Promise<ManagedChromium> => {
          if (closed) return Promise.reject(new Error(`${MCP_NAME}: Session browser is closed`));
          if (callSignal?.aborted) return Promise.reject(callSignal.reason ?? new Error('aborted'));
          if (launched) return Promise.resolve(launched);
          if (!launching) {
            const launch = config.electronExecutable?.trim()
              ? launchManagedElectron(config.electronExecutable, lifetime.signal, config.electronApplication)
              : launchManagedChromium(config.executablePath!, lifetime.signal);
            launching = launch.then(browser => {
              if (closed) { void browser.close(); throw new Error(`${MCP_NAME}: Session browser is closed`); }
              launched = browser;
              return browser;
            }, error => {
              launching = undefined;
              throw error;
            });
          }
          if (!callSignal) return launching;
          return new Promise<ManagedChromium>((resolve, reject) => {
            const onAbort = () => reject(callSignal.reason ?? new Error('aborted'));
            callSignal.addEventListener('abort', onAbort, { once: true });
            launching!.then(
              value => { callSignal.removeEventListener('abort', onAbort); resolve(value); },
              error => { callSignal.removeEventListener('abort', onAbort); reject(error); },
            );
          });
        };
        const gate = await startLazyCdpGate(ensureBrowser);
        const scope = createScope(ctx, agent);
        try {
          signal.throwIfAborted();
          scope.ctx.on('tools/execute', async (exec, next) => {
            if (!exec.name.startsWith(TOOL_PREFIX)) return next();
            if (exec.agent !== agent) {
              if (ctx.tools.get(exec.name, exec.agent) !== ctx.tools.get(exec.name, agent)) return next();
              throw new Error(`${MCP_NAME}: browser tool belongs to another Session`);
            }
            return next();
          });
          await scope.ctx.plugin(McpClient, McpClient.Config({
            transport: 'stdio',
            serverName: MCP_NAME,
            command: process.execPath,
            args: [cli, '--browser', 'chromium', '--cdp-endpoint', gate.endpoint],
            env: scrubbedMcpEnv,
            ...agent.session.header.cwd === undefined ? {} : { cwd: agent.session.header.cwd },
            ...config.toolCallTimeoutMs === undefined ? {} : { toolCallTimeoutMs: config.toolCallTimeoutMs },
            failOnStartupError: true,
            reconnect: { enabled: false },
          }));
          signal.throwIfAborted();
          return {
            value: { ensureBrowser, started: () => launched !== undefined || launching !== undefined, scope, gate: gate.server },
            async close() {
              closed = true;
              lifetime.abort();
              ready.delete(agent);
              active.delete(agent);
              revisions.delete(agent);
              gate.server.close();
              gate.server.closeAllConnections?.();
              try { await scope.dispose(); }
              finally {
                const pending = launched ?? await launching?.catch(() => undefined);
                if (pending) await pending.close();
              }
            },
          };
        } catch (error) {
          closed = true;
          lifetime.abort();
          gate.server.close();
          gate.server.closeAllConnections?.();
          try { await scope.dispose(); }
          finally {
            const pending = launched ?? await launching?.catch(() => undefined);
            if (pending) await pending.close();
          }
          throw error;
        }
      },
    });
    yield async () => {
      stopping = true;
      await resources.dispose();
      ready.clear();
      active.clear();
      revisions.clear();
    };
  }, 'workdsh.browser.sessions');

  ctx.on('agent/created', async ({ agent, signal }) => {
    if (!isBrowserIdentityAllowed()) return;
    await resources.get(agent, signal);
    ready.add(agent);
    agent.ctx.effect(() => () => { ready.delete(agent); active.delete(agent); revisions.delete(agent); }, 'workdsh.browser.activation');
  }, { prepend: true });

  ctx.on('tools/execute', async (exec, next) => {
    const ownResource = RESOURCE_TOOLS.has(exec.name)
      && typeof exec.arguments === 'object' && exec.arguments !== null
      && (exec.arguments as { server?: unknown }).server === MCP_NAME;
    if (!exec.name.startsWith(TOOL_PREFIX) && !ownResource) return next();
    const agent = exec.agent;
    if (stopping || agent === undefined || !ready.has(agent)) {
      throw new Error(`${MCP_NAME}: browser tool belongs to another Session`);
    }
    const revision = revisions.get(agent) ?? 0;
    return resources.run(agent, exec.signal, async (resource, combined) => {
      if (exec.name === `${TOOL_PREFIX}browser_close` && !resource.started()) {
        const text = 'No browser page is open.';
        return { isError: false, value: { content: [{ type: 'text', text }] }, content: [{ type: 'text', text }] };
      }
      const original = exec.signal;
      exec.signal = combined;
      try {
        const result = await next();
        if (!result.isError) {
          const change = browserToolActivity(exec.name, exec.arguments);
          // A page action that began before a successful close must not revive
          // the closed view when its tool result arrives late.
          if (change === 'closed' || (revisions.get(agent) ?? 0) === revision) activity(agent, change);
        }
        return result;
      }
      finally { exec.signal = original; }
    });
  });
}
