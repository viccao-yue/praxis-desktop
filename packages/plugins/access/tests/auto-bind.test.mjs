/**
 * 「固定成员 Host」自动补建会话属主绑定的回归测试（2026-12-08 Web 事故）。
 *
 * 事故形态：Web 成员 Host 的团队组织里 `organizationKind: 'team'`，门层补丁开了
 * `autoBindFixedMemberSessions`，但身份提供方 `workdsh-identity-local` 不在
 * `FIXED_MEMBER_IDENTITY_PROVIDERS` 白名单，于是**每一次工具调用**都被
 * `tools/pre-execute` 判成 `access/runtime-unbound`：知识库页面正常（页面桥不走
 * 工具闸门），模型却一个工具都调不动。这两个用例把「必须放行」和「必须拒绝」
 * 两侧都钉住。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Context } from '@deepseek-ai/cordis';
import {
  FIXED_MEMBER_IDENTITY_PROVIDERS,
  ToolAccessBridge,
  sessionAutoBindBlocked,
} from '../dist/index.js';

const actor = Object.freeze({ principalId: 'owner', organizationId: 'organization', requestId: 'auto-bind', resolvedBy: 'test' });

function profileOf(kind) {
  return Object.freeze({
    principalId: actor.principalId,
    principalKind: 'human',
    resolvedBy: 'workdsh-identity-local',
    organization: Object.freeze({ id: actor.organizationId, kind, name: 'x', revision: 'r1' }),
    membership: Object.freeze({
      organizationId: actor.organizationId,
      principalId: actor.principalId,
      principalKind: 'human',
      role: 'owner',
      state: 'active',
      revision: 'r1',
    }),
  });
}

const decision = (overrides = {}) => sessionAutoBindBlocked({
  identityProviderId: 'workdsh-identity-local',
  profile: profileOf('team'),
  actor,
  autoBindPersonalSessions: true,
  autoBindFixedMemberSessions: true,
  ...overrides,
});

test('Web 成员 Host（team + identity-local + 固定成员开关）允许自动补建绑定', () => {
  assert.equal(decision(), undefined);
  assert.ok(FIXED_MEMBER_IDENTITY_PROVIDERS.includes('workdsh-identity-local'));
});

test('个人组织仍走 autoBindPersonalSessions，团队组织不受它影响', () => {
  assert.equal(decision({ profile: profileOf('personal') }), undefined);
  assert.equal(
    decision({ profile: profileOf('personal'), autoBindPersonalSessions: false }),
    'access/auto-bind-disabled',
  );
});

test('开关关掉、身份不符、提供方不在白名单 —— 三种情形都必须拒绝', () => {
  assert.equal(decision({ autoBindFixedMemberSessions: false }), 'access/auto-bind-disabled');
  assert.equal(
    decision({ profile: { ...profileOf('team'), principalId: 'someone-else' } }),
    'access/auto-bind-disabled',
  );
  assert.equal(
    decision({ identityProviderId: 'workdsh-some-other-provider' }),
    'access/fixed-member-provider-unlisted',
  );
});

/** 直接驱动 `tools/pre-execute` 的那个闸门：事故里被拒的就是它。 */
async function withToolBridge(config, work) {
  const ctx = new Context();
  const owners = new Map();
  const bound = [];
  const audits = [];
  ctx.provide('tools', {});
  ctx.provide('workdshAudit', {
    append: async event => { audits.push(event); },
    flush: async () => {},
  });
  ctx.provide('workdshIdentity', {
    id: 'workdsh-identity-local',
    resolve: async () => actor,
    profile: () => profileOf('team'),
    membership: (organizationId, principalId) => (
      organizationId === actor.organizationId && principalId === actor.principalId
        ? profileOf('team').membership
        : undefined
    ),
  });
  ctx.provide('workdshAccess', {
    sessionOwner: sessionId => owners.get(sessionId),
    bindSession: async (current, { sessionId }) => {
      const binding = { sessionId, organizationId: current.organizationId, ownerPrincipalId: current.principalId, revision: 'auto-bind-1' };
      owners.set(sessionId, binding);
      bound.push(sessionId);
      return binding;
    },
    resolveRuntime: async (current, request) => Object.freeze({
      sessionId: request.sessionId,
      organizationId: current.organizationId,
      principalId: current.principalId,
      requestId: current.requestId,
      runtimeId: request.runtimeId,
      isolation: request.isolation,
      authorizationRevision: 'auto-bind-1',
    }),
  });
  try {
    await ctx.plugin(ToolAccessBridge, config);
    await work({ bridge: ctx.workdshToolAccess, owners, bound, audits });
  } finally {
    await ctx.fiber.dispose();
  }
}

const exec = () => ({ agent: { id: 'session-1' }, token: 'token-1', name: 'kb_search', callId: 'call-1' });

test('团队组织成员：首次工具调用补建绑定后放行（事故的正向验收）', async () => {
  await withToolBridge({ autoBindPersonalSessions: true, autoBindFixedMemberSessions: true }, async ({ bridge, bound, audits }) => {
    const result = await bridge.authorizeTool(exec(), async () => ({ kind: 'allow' }));
    assert.deepEqual(result, { kind: 'allow' });
    assert.deepEqual(bound, ['session-1']);
    assert.equal(audits.length, 0, '放行不应产生 denied 审计');
  });
});

test('团队组织成员：开关关闭时仍是 access/runtime-unbound（不得悄悄放开）', async () => {
  await withToolBridge({ autoBindPersonalSessions: true }, async ({ bridge, bound, audits }) => {
    const result = await bridge.authorizeTool(exec(), async () => ({ kind: 'allow' }));
    assert.equal(result.kind, 'deny');
    assert.match(result.reason, /access\/runtime-unbound/);
    assert.deepEqual(bound, [], '被拒时不得建立任何绑定');
    assert.equal(audits.length, 1);
    assert.equal(audits[0].code, 'access/runtime-unbound');
    assert.equal(audits[0].outcome, 'denied');
  });
});
