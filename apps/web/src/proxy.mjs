/**
 * The front door's forward path.
 *
 * The browser talks only to this process. For each request the door resolves the
 * signed-in member, asks the supervisor for that member's host, and forwards —
 * including the WebSocket upgrade, because the official client keeps its whole
 * live channel on one socket.
 *
 * Three headers are rewritten, and only these: `host` and `origin` name the
 * member host's own loopback origin, and `cookie` carries that host's own
 * sign-in credential instead of the front door's member cookie. The member
 * cookie never reaches a Host process, and a member host never learns which
 * browser is behind the door.
 *
 * One response body may be touched: an HTML document the door has a fragment for
 * (the member identity badge) is decompressed if the Host compressed it, spliced,
 * and sent with a corrected length. Nothing else is read, and a body past the size
 * limit is forwarded byte for byte.
 */
import { request as httpRequest } from 'node:http'
import { connect } from 'node:net'
import { brotliDecompressSync, gunzipSync, inflateSync } from 'node:zlib'
/**
 * Append a fragment before the document's last `</body>`.
 *
 * Nothing passes a fragment today: identity and the console are client-plugin slots
 * now, so the door forwards bytes it did not author. The seam stays because a
 * document the door *must* mark would otherwise grow a second implementation.
 */
const injectIdentity = (document, fragment) => {
  const index = document.toLowerCase().lastIndexOf('</body>')
  if (index < 0) return document
  return `${document.slice(0, index)}${fragment}${document.slice(index)}`
}

const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade'])

/** Documents larger than this are forwarded untouched rather than buffered. */
export const INJECTION_LIMIT = 4 * 1024 * 1024

/** Headers to send upstream for one member host. */
export function forwardedHeaders(headers, target, options = {}) {
  const origin = `http://127.0.0.1:${String(target.port)}`
  const next = {}
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined || HOP_BY_HOP.has(name.toLowerCase())) continue
    const key = name.toLowerCase()
    if (key === 'cookie' || key === 'host' || key === 'origin') continue
    // When the door will splice a document, ask for it uncompressed: decoding is a
    // fallback, not the intended path.
    if (options.acceptIdentity === true && key === 'accept-encoding') continue
    next[name] = value
  }
  next.host = `127.0.0.1:${String(target.port)}`
  if (headers.origin !== undefined) next.origin = origin
  next.cookie = target.cookie
  return next
}

const decompress = (buffer, encoding) => {
  const kind = String(encoding ?? '').toLowerCase().trim()
  if (kind === '' || kind === 'identity') return buffer
  if (kind === 'gzip' || kind === 'x-gzip') return gunzipSync(buffer)
  if (kind === 'deflate') return inflateSync(buffer)
  if (kind === 'br') return brotliDecompressSync(buffer)
  return undefined
}

/**
 * Forward one HTTP exchange.
 * @param request - the incoming `node:http` request.
 * @param response - the response owned until the upstream settles.
 * @param target - `{ port, cookie }` from the supervisor.
 * @param options - `{ body, inject }`: already-read body bytes, and an HTML
 *   fragment to append to a successful HTML document.
 */
export function forwardHttp(request, response, target, options = {}) {
  const injecting = typeof options.inject === 'string' && options.inject.length > 0
  const upstream = httpRequest({
    host: '127.0.0.1',
    port: target.port,
    method: request.method,
    path: request.url,
    headers: forwardedHeaders(request.headers, target, { acceptIdentity: injecting }),
  })
  upstream.on('response', answer => {
    if (!injecting || !isHtmlDocument(answer)) {
      response.writeHead(answer.statusCode ?? 502, answer.headers)
      answer.pipe(response)
      return
    }
    const chunks = []
    let size = 0
    let committed = false
    answer.on('data', chunk => {
      if (!committed) {
        size += chunk.length
        if (size <= INJECTION_LIMIT) {
          chunks.push(chunk)
          return
        }
        // Too big to splice: send what has arrived and stream the rest untouched.
        committed = true
        const headers = { ...answer.headers }
        delete headers['content-length']
        response.writeHead(answer.statusCode ?? 200, headers)
        response.write(Buffer.concat(chunks))
        chunks.length = 0
      }
      response.write(chunk)
    })
    answer.on('end', () => {
      if (committed) {
        response.end()
        return
      }
      const raw = Buffer.concat(chunks)
      const decoded = decodeOrUndefined(raw, answer.headers['content-encoding'])
      if (decoded === undefined) {
        response.writeHead(answer.statusCode ?? 200, answer.headers)
        response.end(raw)
        return
      }
      const spliced = injectIdentity(decoded.toString('utf8'), options.inject)
      if (spliced === undefined) {
        // A document with no end to append to: send the original bytes, still
        // compressed exactly as the Host sent them.
        response.writeHead(answer.statusCode ?? 200, answer.headers)
        response.end(raw)
        return
      }
      const body = Buffer.from(spliced, 'utf8')
      const headers = { ...answer.headers, 'content-length': String(body.length) }
      delete headers['content-encoding']
      delete headers['transfer-encoding']
      response.writeHead(answer.statusCode ?? 200, headers)
      response.end(body)
    })
    answer.on('error', () => response.destroy())
  })
  upstream.on('error', () => {
    if (!response.headersSent) {
      response.writeHead(502, { 'content-type': 'application/json; charset=utf-8' })
      response.end(JSON.stringify({ error: 'member-host-unavailable' }))
      return
    }
    response.destroy()
  })
  if (options.body !== undefined) upstream.end(options.body)
  else request.pipe(upstream)
  request.on('error', () => upstream.destroy())
}

const decodeOrUndefined = (buffer, encoding) => {
  try {
    return decompress(buffer, encoding)
  } catch {
    return undefined
  }
}

/** Whether this answer is a document the door may splice. */
function isHtmlDocument(answer) {
  if ((answer.statusCode ?? 0) !== 200) return false
  return String(answer.headers['content-type'] ?? '').toLowerCase().includes('text/html')
}

/**
 * Forward one WebSocket upgrade by piping the client socket to the member host.
 *
 * The upgrade is written by hand rather than through `http.request` because the
 * door must keep both directions open after the 101: the official client sends
 * frames on the same socket it received the handshake on.
 *
 * @param request - the upgrade request.
 * @param socket - the client socket, owned after this call.
 * @param head - any bytes already read past the request headers.
 * @param target - `{ port, cookie }` from the supervisor.
 */
export function forwardUpgrade(request, socket, head, target) {
  const upstream = connect(target.port, '127.0.0.1')
  const headers = forwardedHeaders(request.headers, target)
  headers.connection = 'Upgrade'
  headers.upgrade = request.headers.upgrade ?? 'websocket'

  upstream.on('connect', () => {
    const lines = [`${request.method ?? 'GET'} ${request.url ?? '/'} HTTP/1.1`]
    for (const [name, value] of Object.entries(headers)) {
      for (const entry of Array.isArray(value) ? value : [value]) lines.push(`${name}: ${String(entry)}`)
    }
    upstream.write(`${lines.join('\r\n')}\r\n\r\n`)
    if (head && head.length > 0) upstream.write(head)
    upstream.pipe(socket)
    socket.pipe(upstream)
  })
  upstream.on('error', () => {
    if (socket.writable) socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n')
    else socket.destroy()
  })
  socket.on('error', () => upstream.destroy())
  socket.on('close', () => upstream.destroy())
  upstream.on('close', () => socket.destroy())
}
