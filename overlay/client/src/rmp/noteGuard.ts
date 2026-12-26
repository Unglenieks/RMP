// RMP: a Crew Book Car save says which content it was made from, so a save from an older copy (a phone request
// held up while the desktop saved) is refused with 409 instead of undoing the newer figures (Panel v1 R2 Astra 4).
// The server checks the header in collab.controller (patch 0042). Saves without it behave as before.
import { apiClient } from '../api/client'

const expected = new Map<number, string>()
let installed = false
function install() {
  if (installed) return
  installed = true
  apiClient.interceptors.request.use(cfg => {
    const m = String(cfg.method).toLowerCase() === 'put' ? /\/collab\/notes\/(\d+)$/.exec(cfg.url ?? '') : null
    const sha = m ? expected.get(Number(m[1])) : undefined
    if (m && sha) {
      expected.delete(Number(m[1]))
      cfg.headers.set?.('X-RMP-If-Content-SHA256', sha)
    }
    return cfg
  })
}

export async function rmpSha256(text: string): Promise<string | null> {
  try {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
    return Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('')
  } catch { return null }
}

/** The next PUT of this note carries the SHA-256 of `base`, the content the edit started from. */
export async function rmpGuardNextSave(noteId: number, base: string) {
  install()
  const sha = await rmpSha256(base)
  if (sha) expected.set(noteId, sha)
  else expected.delete(noteId)
}

export const rmpIsConflict = (e: unknown) => (e as { response?: { status?: number } })?.response?.status === 409
