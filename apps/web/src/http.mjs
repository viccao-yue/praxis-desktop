/**
 * The little HTTP plumbing the front door needs and does not get from `node:http`.
 */

/** Responses larger than this are refused rather than buffered. */
export const MAX_BODY_BYTES = 64 * 1024

/**
 * Read a request body.
 * @returns the bytes, or undefined when the body exceeded the cap.
 */
export const readBody = request =>
  new Promise(resolve => {
    const chunks = []
    let length = 0
    request.on('data', chunk => {
      length += chunk.length
      if (length > MAX_BODY_BYTES) {
        request.destroy()
        resolve(undefined)
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => resolve(Buffer.concat(chunks)))
    request.on('error', () => resolve(undefined))
  })

/** Read and parse a JSON body. `{ ok: false }` when it is not JSON or too large. */
export async function readJson(request) {
  const body = await readBody(request)
  if (body === undefined) return { ok: false, status: 413, error: 'body-too-large' }
  if (body.length === 0) return { ok: true, value: {} }
  try {
    const value = JSON.parse(body.toString('utf8'))
    return { ok: true, value: value ?? {} }
  } catch {
    return { ok: false, status: 400, error: 'invalid-json' }
  }
}

/** Answer with JSON. */
export const json = (response, status, body, headers = {}) => {
  const text = JSON.stringify(body)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
    ...headers,
  })
  response.end(text)
}

/** Answer with HTML. */
export const html = (response, status, body, headers = {}) => {
  response.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    ...headers,
  })
  response.end(body)
}

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

/**
 * Escape text that is about to become part of an HTML document.
 *
 * Everything this door renders comes from the instance's own documents or from a
 * name an administrator typed, but "trusted" markup is how displays get owned: a
 * display name is attacker-chosen in any organization with more than one person.
 */
export const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, character => ESCAPES[character])

/** Redirect, which is how a browser is moved to the right page. */
export const redirect = (response, location, status = 302, headers = {}) => {
  response.writeHead(status, { location, 'cache-control': 'no-store', ...headers })
  response.end()
}

/** Release exactly once: `close` and `finish` can both fire for one exchange. */
export const once = fn => {
  let done = false
  return () => {
    if (done) return
    done = true
    fn()
  }
}
