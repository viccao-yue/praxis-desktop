import { randomUUID, X509Certificate } from 'node:crypto'
import { closeSync, constants, fstatSync, openSync, readSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { enterpriseConnection } from './connection-mode.ts'

export interface EnterpriseConnectionFile {
  readonly version: 1
  readonly backendUrl: string
  readonly serverCertificatePem: string
}

export interface BackendPreference {
  backend: string
  trust?: EnterpriseConnectionFile
}

/** A manual address may be used for the current login, but only another verified import can replace saved trust. */
export function shouldRememberManualBackend(backend: string, saved?: BackendPreference, managed?: string): boolean {
  return !managed && !saved?.trust && saved?.backend !== backend
}

const maxFileSize = 24 * 1024
const certificatePem = /^-----BEGIN CERTIFICATE-----\r?\n(?:[A-Za-z0-9+/=]+\r?\n)+-----END CERTIFICATE-----(?:\r?\n)?$/

function readJson(path: string): unknown {
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size > maxFileSize) throw new Error('企业连接文件无效或过大')
    const data = Buffer.alloc(maxFileSize + 1)
    let size = 0
    while (size < data.length) {
      const read = readSync(fd, data, size, data.length - size, null)
      if (!read) break
      size += read
    }
    if (size > maxFileSize) throw new Error('企业连接文件过大')
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(0, size)))
  } finally {
    closeSync(fd)
  }
}

export function parseEnterpriseConnectionFile(value: unknown): EnterpriseConnectionFile {
  const file = value as Partial<EnterpriseConnectionFile> | null
  if (!file || typeof file !== 'object' || Object.keys(file).length !== 3 || file.version !== 1
      || typeof file.backendUrl !== 'string' || file.backendUrl.length > 512
      || !/^https:\/\/[^/?#\\@\s]+\/?$/i.test(file.backendUrl)
      || typeof file.serverCertificatePem !== 'string' || file.serverCertificatePem.length > 16 * 1024
      || !certificatePem.test(file.serverCertificatePem)) {
    throw new Error('企业连接文件格式不正确或版本不受支持')
  }
  try { new X509Certificate(file.serverCertificatePem) }
  catch { throw new Error('企业连接文件中的服务器证书无效') }
  return Object.freeze({
    version: 1,
    backendUrl: enterpriseConnection(file.backendUrl).portalOrigin,
    serverCertificatePem: file.serverCertificatePem,
  })
}

export function readEnterpriseConnectionFile(path: string): EnterpriseConnectionFile {
  try { return parseEnterpriseConnectionFile(readJson(path)) }
  catch (error) {
    if (error instanceof SyntaxError || error instanceof TypeError)
      throw new Error('企业连接文件格式不正确，请让管理员重新发送')
    throw error
  }
}

export function readBackendPreference(path: string): BackendPreference {
  const value = readJson(path) as Partial<BackendPreference> | null
  if (typeof value?.backend !== 'string') throw new Error('无效的企业地址偏好')
  const backend = enterpriseConnection(value.backend).portalOrigin
  if (value.trust === undefined) return { backend }
  const trust = parseEnterpriseConnectionFile(value.trust)
  if (backend !== trust.backendUrl) throw new Error('已保存的企业地址与证书不匹配')
  return { backend, trust }
}

export function writeBackendPreference(path: string, preference: BackendPreference): void {
  const temporary = `${path}.${randomUUID()}.tmp`
  try {
    writeFileSync(temporary, JSON.stringify(preference), { mode: 0o600, flag: 'wx' })
    renameSync(temporary, path)
  } finally {
    rmSync(temporary, { force: true })
  }
}

export interface CredentialCipher {
  encrypt(plaintext: string): string
  decrypt(ciphertext: string): string
}

export interface RememberedCredential {
  account: string
  password?: string
}

type StoredAccountEntry = {
  account: string
  passwordEnc?: string
}
type RememberedAccounts = Record<string, StoredAccountEntry>

function readRememberedAccountsMap(path: string): RememberedAccounts {
  try {
    const raw = readJson(path)
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
    const out: RememberedAccounts = {}
    for (const [origin, entry] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof origin !== 'string') continue
      if (typeof entry === 'string' && entry.trim().length > 0 && entry.length <= 254) {
        out[origin] = { account: entry.trim() }
      } else if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
        const rec = entry as Record<string, unknown>
        if (typeof rec.account === 'string' && rec.account.trim().length > 0 && rec.account.length <= 254) {
          const passwordEnc = typeof rec.passwordEnc === 'string' && rec.passwordEnc.length > 0 && rec.passwordEnc.length <= 4096
            ? rec.passwordEnc
            : undefined
          out[origin] = passwordEnc ? { account: rec.account.trim(), passwordEnc } : { account: rec.account.trim() }
        }
      }
    }
    return out
  } catch {
    return {}
  }
}

function writeRememberedAccountsMap(path: string, accounts: RememberedAccounts): void {
  const entries = Object.entries(accounts).slice(-64)
  const temporary = `${path}.${randomUUID()}.tmp`
  try {
    writeFileSync(temporary, JSON.stringify(Object.fromEntries(entries), null, 2) + '\n', { mode: 0o600, flag: 'wx' })
    renameSync(temporary, path)
  } finally {
    rmSync(temporary, { force: true })
  }
}

/** Read the last remembered login account and OS-encrypted password (if available) for a backend origin. */
export function readRememberedCredential(
  path: string,
  backendOrigin: string,
  cipher?: CredentialCipher,
): RememberedCredential {
  const entry = readRememberedAccountsMap(path)[backendOrigin]
  if (!entry) return { account: '' }
  if (!entry.passwordEnc || !cipher) return { account: entry.account }
  try {
    const password = cipher.decrypt(entry.passwordEnc)
    return password ? { account: entry.account, password } : { account: entry.account }
  } catch {
    return { account: entry.account }
  }
}

/** Persist or clear the remembered login account and OS-encrypted password for a backend origin. */
export function writeRememberedCredential(
  path: string,
  backendOrigin: string,
  credential?: RememberedCredential,
  cipher?: CredentialCipher,
): void {
  const accounts = readRememberedAccountsMap(path)
  const trimmed = credential?.account?.trim()
  if (trimmed && trimmed.length <= 254) {
    let passwordEnc: string | undefined
    if (credential?.password && cipher) {
      try { passwordEnc = cipher.encrypt(credential.password) } catch { passwordEnc = undefined }
    }
    accounts[backendOrigin] = passwordEnc ? { account: trimmed, passwordEnc } : { account: trimmed }
  } else {
    delete accounts[backendOrigin]
  }
  writeRememberedAccountsMap(path, accounts)
}

/** Drop only the saved password (e.g. after a 401 password change) while keeping the account remembered. */
export function clearRememberedPassword(path: string, backendOrigin: string): void {
  const accounts = readRememberedAccountsMap(path)
  const entry = accounts[backendOrigin]
  if (!entry?.passwordEnc) return
  accounts[backendOrigin] = { account: entry.account }
  writeRememberedAccountsMap(path, accounts)
}

export function readRememberedAccount(path: string, backendOrigin: string): string {
  return readRememberedCredential(path, backendOrigin).account
}

export function writeRememberedAccount(path: string, backendOrigin: string, account?: string): void {
  writeRememberedCredential(path, backendOrigin, account ? { account } : undefined)
}
