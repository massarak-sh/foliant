import http from 'node:http'
import { createHash, randomBytes } from 'node:crypto'
import type { AddressInfo } from 'node:net'

/**
 * A small Google Drive client for backups, talking to Google's REST API directly.
 *
 * Sign-in uses the standard flow for desktop apps: Foliant opens the browser at Google's sign-in
 * page and listens on a temporary local address (127.0.0.1) for Google to hand back a one-time
 * code (with PKCE, so the code is useless to anyone else). Only the `drive.file` permission is
 * asked for: Foliant can see and change the files it created itself, nothing else in the Drive.
 */

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke'
const API = 'https://www.googleapis.com/drive/v3'
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files'
export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file'
const FOLDER_MIME = 'application/vnd.google-apps.folder'
export const DRIVE_ROOT_FOLDER = 'Foliant Backups'

/** Sign-in is missing, expired or was withdrawn: the person has to sign in again. */
export class DriveAuthError extends Error {}

export interface DriveDeps {
  fetch: typeof fetch
  openExternal: (url: string) => Promise<void> | void
  loadToken: () => Promise<string | null>
  saveToken: (refreshToken: string | null) => Promise<void>
}

export interface DriveCreds {
  clientId: string
  clientSecret: string
}

export interface DriveFile {
  id: string
  name: string
  createdTime: string
  size?: string
  md5Checksum?: string
  appProperties?: Record<string, string>
}

const b64url = (b: Buffer): string => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const q = (s: string): string => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")

export class GoogleDrive {
  private access: { token: string; expires: number } | null = null

  constructor(
    private creds: () => DriveCreds,
    private deps: DriveDeps
  ) {}

  async hasToken(): Promise<boolean> {
    return !!(await this.deps.loadToken())
  }

  // ---------- sign-in ----------

  private pendingSignIn: { cancel: () => void } | null = null

  /** Opens the browser for Google sign-in and waits (up to 5 minutes) for the person to finish. */
  async signIn(): Promise<{ email?: string }> {
    const { clientId, clientSecret } = this.creds()
    if (!clientId) throw new Error('Add the Google client ID first (see the setup steps).')
    this.pendingSignIn?.cancel()
    const verifier = b64url(randomBytes(32))
    const challenge = b64url(createHash('sha256').update(verifier).digest())
    const state = b64url(randomBytes(16))

    const { code, redirectUri } = await new Promise<{ code: string; redirectUri: string }>((resolve, reject) => {
      let redirectUri = ''
      const server = http.createServer((req, res) => {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1')
        if (url.pathname !== '/') {
          res.writeHead(404).end()
          return
        }
        const err = url.searchParams.get('error')
        const got = url.searchParams.get('code')
        const okState = url.searchParams.get('state') === state
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end(page(got && okState ? 'Foliant is connected to Google Drive.' : 'Sign-in was not completed.', 'You can close this tab and go back to Foliant.'))
        if (err) finish(new Error(err === 'access_denied' ? 'Sign-in was cancelled.' : `Google said: ${err}`))
        else if (got && okState) finish(null, got)
      })
      const timer = setTimeout(() => finish(new Error('Sign-in took too long. Please try again.')), 5 * 60_000)
      const finish = (e: Error | null, c?: string): void => {
        clearTimeout(timer)
        this.pendingSignIn = null
        server.close()
        server.closeAllConnections?.()
        if (e) reject(e)
        else resolve({ code: c!, redirectUri })
      }
      this.pendingSignIn = { cancel: () => finish(new Error('Sign-in was cancelled.')) }
      server.on('error', (e) => finish(e))
      server.listen(0, '127.0.0.1', () => {
        redirectUri = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
        const url = new URL(AUTH_URL)
        url.search = new URLSearchParams({
          client_id: clientId,
          redirect_uri: redirectUri,
          response_type: 'code',
          scope: DRIVE_SCOPE,
          access_type: 'offline',
          prompt: 'consent',
          code_challenge: challenge,
          code_challenge_method: 'S256',
          state
        }).toString()
        void Promise.resolve(this.deps.openExternal(url.toString())).catch((e) => finish(e as Error))
      })
    })

    const tok = await this.tokenRequest({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
      code_verifier: verifier
    })
    if (!tok.refresh_token) throw new Error('Google did not grant lasting access. Please try again.')
    await this.deps.saveToken(tok.refresh_token)
    this.access = { token: tok.access_token, expires: Date.now() + (tok.expires_in - 60) * 1000 }
    return { email: await this.email().catch(() => undefined) }
  }

  cancelSignIn(): void {
    this.pendingSignIn?.cancel()
  }

  async signOut(): Promise<void> {
    const refresh = await this.deps.loadToken()
    this.access = null
    await this.deps.saveToken(null)
    if (refresh) {
      await this.deps
        .fetch(REVOKE_URL, { method: 'POST', body: new URLSearchParams({ token: refresh }) })
        .catch(() => undefined)
    }
  }

  private async tokenRequest(body: Record<string, string>): Promise<{ access_token: string; expires_in: number; refresh_token?: string }> {
    const r = await this.deps.fetch(TOKEN_URL, { method: 'POST', body: new URLSearchParams(body) })
    const json = (await r.json().catch(() => ({}))) as Record<string, unknown>
    if (!r.ok) {
      if (json.error === 'invalid_grant') throw new DriveAuthError('The Google sign-in has expired. Please sign in again.')
      if (json.error === 'invalid_client') throw new DriveAuthError('Google does not recognise the client ID or secret. Please check them.')
      throw new Error(`Google sign-in failed (${String(json.error_description ?? json.error ?? r.status)}).`)
    }
    return json as { access_token: string; expires_in: number; refresh_token?: string }
  }

  private async accessToken(): Promise<string> {
    if (this.access && this.access.expires > Date.now()) return this.access.token
    const refresh = await this.deps.loadToken()
    if (!refresh) throw new DriveAuthError('Not signed in to Google Drive.')
    const { clientId, clientSecret } = this.creds()
    const tok = await this.tokenRequest({
      refresh_token: refresh,
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: 'refresh_token'
    })
    this.access = { token: tok.access_token, expires: Date.now() + (tok.expires_in - 60) * 1000 }
    return tok.access_token
  }

  // ---------- REST ----------

  private async call(url: string, init: RequestInit = {}, retried = false): Promise<Response> {
    const token = await this.accessToken()
    const r = await this.deps.fetch(url, { ...init, headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${token}` } })
    if (r.status === 401 && !retried) {
      this.access = null
      return this.call(url, init, true)
    }
    if (!r.ok) {
      const text = await r.text().catch(() => '')
      let msg = text
      try {
        msg = (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? text
      } catch {
        /* not JSON */
      }
      if (r.status === 401) throw new DriveAuthError('Google Drive refused the sign-in. Please sign in again.')
      throw new Error(`Google Drive error ${r.status}: ${msg.slice(0, 200)}`)
    }
    return r
  }

  private async json<T>(url: string, init?: RequestInit): Promise<T> {
    return (await (await this.call(url, init)).json()) as T
  }

  async email(): Promise<string | undefined> {
    const r = await this.json<{ user?: { emailAddress?: string } }>(`${API}/about?fields=user(emailAddress)`)
    return r.user?.emailAddress
  }

  private async findOne(query: string): Promise<DriveFile | undefined> {
    const url = `${API}/files?${new URLSearchParams({ q: query, fields: 'files(id,name,createdTime)', pageSize: '10', spaces: 'drive' })}`
    return (await this.json<{ files: DriveFile[] }>(url)).files[0]
  }

  private async createFolder(name: string, appProperties: Record<string, string>, parent?: string): Promise<string> {
    const body = { name, mimeType: FOLDER_MIME, appProperties, ...(parent ? { parents: [parent] } : {}) }
    const r = await this.json<{ id: string }>(`${API}/files?fields=id`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    })
    return r.id
  }

  /** "Foliant Backups/<project title>" in My Drive, found again by hidden tags even if renamed. */
  async projectFolder(projectId: string, title: string): Promise<string> {
    const notTrashed = `trashed=false and mimeType='${FOLDER_MIME}'`
    const root =
      (await this.findOne(`appProperties has { key='foliant' and value='root' } and ${notTrashed}`))?.id ??
      (await this.createFolder(DRIVE_ROOT_FOLDER, { foliant: 'root' }))
    const existing = await this.findOne(
      `appProperties has { key='foliantProject' and value='${q(projectId)}' } and '${q(root)}' in parents and ${notTrashed}`
    )
    return existing?.id ?? (await this.createFolder(title, { foliantProject: projectId }, root))
  }

  /** Uploads a file and checks Google's checksum against ours. */
  async upload(folderId: string, name: string, bytes: Uint8Array, appProperties: Record<string, string>): Promise<DriveFile> {
    const meta = { name, parents: [folderId], mimeType: 'application/zip', appProperties }
    const start = await this.call(`${UPLOAD}?uploadType=resumable&fields=id,name,createdTime,size,md5Checksum`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': 'application/zip',
        'X-Upload-Content-Length': String(bytes.byteLength)
      },
      body: JSON.stringify(meta)
    })
    const location = start.headers.get('location')
    if (!location) throw new Error('Google Drive did not accept the upload.')
    const file = await this.json<DriveFile>(location, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/zip' },
      body: bytes as unknown as BodyInit
    })
    const expected = createHash('md5').update(bytes).digest('hex')
    if (file.md5Checksum && file.md5Checksum !== expected) {
      await this.trash(file.id).catch(() => undefined)
      throw new Error('The uploaded copy did not match. It will be uploaded again.')
    }
    return file
  }

  async listBackups(folderId: string): Promise<DriveFile[]> {
    const out: DriveFile[] = []
    let pageToken = ''
    do {
      const params = new URLSearchParams({
        q: `'${q(folderId)}' in parents and trashed=false and appProperties has { key='foliantBackup' and value='1' }`,
        fields: 'nextPageToken,files(id,name,createdTime,size,md5Checksum,appProperties)',
        pageSize: '200',
        spaces: 'drive'
      })
      if (pageToken) params.set('pageToken', pageToken)
      const r = await this.json<{ files: DriveFile[]; nextPageToken?: string }>(`${API}/files?${params}`)
      out.push(...r.files)
      pageToken = r.nextPageToken ?? ''
    } while (pageToken)
    return out
  }

  /** Moves a file to the Drive trash (Google keeps it there for 30 days). */
  async trash(fileId: string): Promise<void> {
    await this.call(`${API}/files/${encodeURIComponent(fileId)}?fields=id`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trashed: true })
    })
  }
}

function page(title: string, text: string): string {
  return `<!doctype html><meta charset="utf-8"><title>Foliant</title>
<body style="font-family:-apple-system,Segoe UI,sans-serif;background:#f5f5f7;color:#1d1d1f;display:flex;align-items:center;justify-content:center;height:100vh;margin:0">
<div style="background:#fff;padding:40px 48px;border-radius:14px;box-shadow:0 4px 24px rgba(0,0,0,.08);text-align:center">
<h2 style="margin:0 0 8px;font-weight:600">${title}</h2><p style="margin:0;color:#6e6e73">${text}</p></div>`
}
