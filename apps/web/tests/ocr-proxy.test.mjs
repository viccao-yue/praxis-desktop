import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createAuditLog } from '../src/audit.mjs'
import { instanceLayout } from '../src/instance.mjs'
import { createMemberLoginSessions } from '../src/login-sessions.mjs'
import { seedOwner } from '../src/bootstrap.mjs'
import { activateMember, issueMember, readRoster, writeRoster } from '../src/roster.mjs'
import { createFrontDoor } from '../src/server.mjs'
import { memberHostEnv } from '../src/supervisor.mjs'

function listen(server) {
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      resolve(`http://127.0.0.1:${addr.port}`)
    })
  })
}

function close(server) {
  return new Promise(resolve => server.close(resolve))
}

async function signIn(baseUrl, memberId, secret) {
  const res = await fetch(`${baseUrl}/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ memberId, secret }),
  })
  assert.equal(res.status, 200)
  return res.headers.get('set-cookie').split(';')[0]
}

test('memberHostEnv separates private member cache from team shared cache and passes OCR proxy credentials', () => {
  const root = mkdtempSync(join(tmpdir(), 'web-ocr-env-'))
  try {
    const layout = instanceLayout(root)
    const home = layout.memberHome('alice')
    const env = memberHostEnv(layout, home, {}, {
      ocrProxyUrl: 'http://127.0.0.1:39077',
      ocrProxyToken: 'secret-token-123',
    })
    assert.equal(env.WORKDSH_ASSETS_CACHE_ROOT, join(home, 'assets-cache'))
    assert.equal(env.WORKDSH_ASSETS_TEAM_CACHE_ROOT, layout.assetsCache)
    assert.notEqual(env.WORKDSH_ASSETS_CACHE_ROOT, env.WORKDSH_ASSETS_TEAM_CACHE_ROOT)
    assert.equal(env.WORKDSH_OCR_PROXY_URL, 'http://127.0.0.1:39077')
    assert.equal(env.WORKDSH_OCR_PROXY_TOKEN, 'secret-token-123')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('Web /admin/ocr hot-reloads without restarting hosts, rejects members, and runs cross-member priority queue proxy', async () => {
  const root = mkdtempSync(join(tmpdir(), 'web-ocr-proxy-'))
  const layout = instanceLayout(root)
  const audit = createAuditLog(layout)

  // Seed owner + plain member
  seedOwner(layout)
  const seededRoster = readRoster(layout)
  const { roster: r1 } = activateMember(seededRoster, 'owner', 'OwnerPass123!')
  const { roster: r2 } = issueMember(r1, { id: 'bob', role: 'member', issuedBy: 'owner' })
  const { roster: r3 } = activateMember(r2, 'bob', 'MemberPass123!')
  writeRoster(layout, r3)

  let invalidateCount = 0
  const fakeSupervisor = {
    invalidate() { invalidateCount += 1; return 1 },
    status() { return [] },
    stop() {},
    ensure() { throw new Error('should not spawn host in control-plane test') },
  }

  // Mock PaddleOCR-VL upstream with manual gate for priority preemption test
  const ocrOrder = []
  const gates = new Map()
  const mockPaddle = http.createServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ errorCode: 0, errorMsg: 'Healthy' }))
      return
    }
    let raw = ''
    req.on('data', c => { raw += c })
    req.on('end', () => {
      const body = JSON.parse(raw)
      const tag = Buffer.from(body.file, 'base64').toString('utf8')
      ocrOrder.push(tag)
      const sendOk = () => {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({
          errorCode: 0,
          errorMsg: 'Success',
          result: {
            layoutParsingResults: [{
              markdown: { text: `# 识别结果：${tag}\n\n这是一段超过八十个字符的正式政企通知正文内容，用于验证版面识别与文本分类逻辑在门层代理下完整工作。` },
              prunedResult: {
                width: 1000,
                height: 1400,
                parsing_res_list: [
                  { block_label: 'doc_title', block_bbox: [10, 10, 800, 80], block_content: tag },
                  { block_label: 'text', block_bbox: [10, 100, 900, 400], block_content: '正文' },
                ],
              },
            }],
          },
        }))
      }
      if (tag.startsWith('HOLD:')) {
        gates.set(tag, sendOk)
      } else {
        sendOk()
      }
    })
  })

  const paddleUrl = await listen(mockPaddle)
  const sessions = createMemberLoginSessions({ rosterOf: () => r3 })
  const door = createFrontDoor({ layout, sessions, supervisor: fakeSupervisor, audit })
  const doorUrl = await listen(door)

  try {
    const ownerCookie = await signIn(doorUrl, 'owner', 'OwnerPass123!')
    const bobCookie = await signIn(doorUrl, 'bob', 'MemberPass123!')

    // 1. Plain member is forbidden from /admin/ocr; browsers cannot hit /_internal/ocr/*
    const memberDenied = await fetch(`${doorUrl}/admin/ocr`, { headers: { cookie: bobCookie } })
    assert.equal(memberDenied.status, 403)
    const internalNoToken = await fetch(`${doorUrl}/_internal/ocr/status`, { headers: { cookie: ownerCookie } })
    assert.equal(internalNoToken.status, 403)

    // 2. Owner reads default OCR config -> enabled=true, configured=false
    const initRes = await fetch(`${doorUrl}/admin/ocr`, { headers: { cookie: ownerCookie } })
    assert.equal(initRes.status, 200)
    const initBody = await initRes.json()
    assert.equal(initBody.enabled, true)
    assert.equal(initBody.configured, false)

    // 3. Owner tests connectivity before saving
    const testRes = await fetch(`${doorUrl}/admin/ocr/test`, {
      method: 'POST',
      headers: { cookie: ownerCookie, 'content-type': 'application/json' },
      body: JSON.stringify({ endpoint: paddleUrl }),
    })
    assert.equal(testRes.status, 200)
    const testBody = await testRes.json()
    assert.equal(testBody.ok, true)

    // 4. Owner saves OCR config with maxConcurrency=1 -> hot-reloads with ZERO host restarts!
    const saveRes = await fetch(`${doorUrl}/admin/ocr`, {
      method: 'PUT',
      headers: { cookie: ownerCookie, 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: true, endpoint: paddleUrl, maxConcurrency: 1 }),
    })
    assert.equal(saveRes.status, 200)
    const saveBody = await saveRes.json()
    assert.equal(saveBody.configured, true)
    assert.equal(saveBody.hotReloaded, true)
    assert.equal(invalidateCount, 0, 'Saving /admin/ocr must NOT restart member Hosts!')

    // 5. Internal proxy verifies token & runs P0 chat ahead of P2 KB ingest
    const hostHeaders = {
      'content-type': 'application/json',
      'x-kaiwu-ocr-token': door.ocrProxy.token,
    }
    const callParse = (tag, sha, priority) => fetch(`${doorUrl}/_internal/ocr/parse`, {
      method: 'POST',
      headers: hostHeaders,
      body: JSON.stringify({
        fileBase64: Buffer.from(tag, 'utf8').toString('base64'),
        fileName: `${tag}.png`,
        fileType: 'image',
        sha256: sha,
        priority,
      }),
    }).then(r => r.json())

    // Occupy the 1 concurrency slot
    const pHold = callParse('HOLD:job1', '1'.repeat(64), 2)
    await new Promise(r => setTimeout(r, 30))
    // Enqueue P2 KB ingest first, then P0 chat
    const pKb = callParse('kb-low', '2'.repeat(64), 2)
    const pChat = callParse('chat-urgent', '3'.repeat(64), 0)
    await new Promise(r => setTimeout(r, 30))

    // Queue status visible via /admin/ocr/queue
    const qRes = await fetch(`${doorUrl}/admin/ocr/queue`, { headers: { cookie: ownerCookie } })
    const qBody = await qRes.json()
    assert.equal(qBody.queue.running, 1)
    assert.equal(qBody.queue.queued, 2)
    assert.equal(qBody.queue.byPriority[0], 1)
    assert.equal(qBody.queue.byPriority[2], 1)

    // Release hold -> chat-urgent (P0) MUST execute before kb-low (P2)!
    gates.get('HOLD:job1')()
    const [rHold, rChat, rKb] = await Promise.all([pHold, pChat, pKb])
    assert.equal(rHold.ok, true)
    assert.equal(rChat.ok, true)
    assert.equal(rKb.ok, true)
    assert.deepEqual(ocrOrder, ['HOLD:job1', 'chat-urgent', 'kb-low'])
    assert.equal(rChat.result.visualClass, 'text_dominant')
  } finally {
    await close(door)
    await close(mockPaddle)
    rmSync(root, { recursive: true, force: true })
  }
})
