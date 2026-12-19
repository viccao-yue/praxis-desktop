/** Minimal cookie reading and writing for the member carrier. */

/** Parse a `Cookie` request header into a plain object. */
export function parseCookies(header) {
  const jar = Object.create(null)
  if (typeof header !== 'string' || !header) return jar
  for (const part of header.split(';')) {
    const index = part.indexOf('=')
    if (index < 1) continue
    const name = part.slice(0, index).trim()
    if (!name || name in jar) continue
    let value = part.slice(index + 1).trim()
    if (value.startsWith('"') && value.endsWith('"') && value.length > 1) value = value.slice(1, -1)
    try {
      jar[name] = decodeURIComponent(value)
    } catch {
      jar[name] = value
    }
  }
  return jar
}

/**
 * Serialize one `Set-Cookie` value.
 * @param name - cookie name.
 * @param value - cookie value, URL-encoded; an empty value with `maxAge: 0`
 *   clears the cookie.
 * @param options - lifetime and scope.
 */
export function serializeCookie(name, value, options = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`]
  parts.push(`Path=${options.path ?? '/'}`)
  const maxAge = options.maxAge
  if (maxAge !== undefined) parts.push(`Max-Age=${String(Math.max(0, Math.trunc(maxAge)))}`)
  if (options.expires instanceof Date) parts.push(`Expires=${options.expires.toUTCString()}`)
  if (options.httpOnly !== false) parts.push('HttpOnly')
  if (options.secure === true) parts.push('Secure')
  parts.push(`SameSite=${options.sameSite ?? 'Lax'}`)
  return parts.join('; ')
}
