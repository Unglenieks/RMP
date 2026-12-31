// RMP: a Crew Book note save says which content it was made from, so a save from an older copy (a phone draft opened
// before the desktop's correction) is refused with 409 instead of undoing the newer figures (Panel v1 R2 Astra 4,
// R6 Astra 2). The guard travels with THIS request only: the base is the note's title and content when the editor opened
// (or the Car setup's saved text), passed as `rmpBase` and sent as a header. The server checks it and writes only if the
// row still holds that exact title and content, so a rename on another device also refuses a stale save (patches 0042,
// 0047, Panel 2 R1 Astra 2). Saves without a base behave as before.
import { apiClient, collabApi } from '../api/client'
import { rmpBookNote } from './crewRoles'

export async function rmpSha256(text: string): Promise<string | null> {
  try {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
    return Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('')
  } catch { return null }
}

const ROLES = ['car', 'fuel', 'contacts'] as const
/** A Car, Fuel or Contacts note by the Crew Book's own title rule. */
export const rmpIsBookTitle = (title: string | null | undefined) => ROLES.some(r => !!rmpBookNote([{ title }], r))

/** The version a save was made from: the note's title and content as the editor (or Car setup) last saw them saved. */
export interface RmpBase { title?: string | null; content?: string | null }
/** The text the guard hashes; the server hashes the stored row the same way. */
export const rmpNoteVersion = (b: RmpBase) => `${String(b.title ?? '')}\u0000${String(b.content ?? '')}`

/** The edit's data with its base, for any existing note's editor save. Every note is guarded, not only Car, Fuel and
 *  Contacts: an ordinary note can become the Crew Book's Car on another device while this editor is open, and a stale
 *  save must not undo that (Panel 2 R2 Astra 2). `base` defaults to the note itself; the phone passes the base its draft
 *  inherited instead. A pin toggle doesn't come through here and stays unguarded. */
export function rmpWithBase<D extends { title?: string | null }>(note: RmpBase | null | undefined, data: D, base: RmpBase | null | undefined = note): D & { rmpBase?: RmpBase } {
  return note && base ? { ...data, rmpBase: { title: base.title ?? null, content: base.content ?? null } } : data
}

// SHA-256 in plain JS, so a guarded save goes out at once like any other save (the editors and the phone's pending-save
// logic expect the request to start synchronously) and works where crypto.subtle is missing.
const K = Uint32Array.from([0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2])
export function rmpSha256Sync(text: string): string {
  const msg = new TextEncoder().encode(text)
  const len = ((msg.length + 9 + 63) >> 6) << 6
  const buf = new Uint8Array(len); buf.set(msg); buf[msg.length] = 0x80
  const view = new DataView(buf.buffer)
  view.setUint32(len - 8, Math.floor(msg.length / 0x20000000)); view.setUint32(len - 4, (msg.length << 3) >>> 0)
  const h = Uint32Array.from([0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19])
  const w = new Uint32Array(64)
  const r = (x: number, n: number) => (x >>> n) | (x << (32 - n))
  for (let o = 0; o < len; o += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(o + i * 4)
    for (let i = 16; i < 64; i++) {
      const s0 = r(w[i-15], 7) ^ r(w[i-15], 18) ^ (w[i-15] >>> 3), s1 = r(w[i-2], 17) ^ r(w[i-2], 19) ^ (w[i-2] >>> 10)
      w[i] = (w[i-16] + s0 + w[i-7] + s1) >>> 0
    }
    let [a, b, c, d, e, f, g, hh] = h
    for (let i = 0; i < 64; i++) {
      const t1 = (hh + (r(e, 6) ^ r(e, 11) ^ r(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) >>> 0
      const t2 = ((r(a, 2) ^ r(a, 13) ^ r(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0
      hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0
    }
    h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e; h[5] += f; h[6] += g; h[7] += hh
  }
  return Array.from(h, x => x.toString(16).padStart(8, '0')).join('')
}

// The hash travels inside the one request body it guards; this interceptor moves it to the header and strips it, so it
// can never attach to another save (axios copies the body, so it can't be keyed by object identity).
const FIELD = 'rmpIfNoteSha'
let installed = false
function install() {
  if (installed) return
  installed = true
  apiClient.interceptors.request.use(cfg => {
    const d = cfg.data as Record<string, unknown> | undefined
    if (d && typeof d === 'object' && typeof d[FIELD] === 'string') {
      const { [FIELD]: sha, ...rest } = d
      cfg.data = rest
      cfg.headers.set?.('X-RMP-If-Note-SHA256', sha as string)
    }
    return cfg
  })
}

/** collabApi.updateNote, guarded when the data carries `rmpBase` (the title and content the edit began from). */
export function rmpUpdateNote(tripId: number | string, noteId: number, data: { rmpBase?: RmpBase } & Record<string, unknown>) {
  const { rmpBase, ...body } = data
  if (rmpBase === undefined) return collabApi.updateNote(tripId, noteId, body as never)
  install()
  return collabApi.updateNote(tripId, noteId, { ...body, [FIELD]: rmpSha256Sync(rmpNoteVersion(rmpBase)) } as never)
}

export const rmpIsConflict = (e: unknown) => (e as { response?: { status?: number } })?.response?.status === 409
export const RMP_NOTE_CONFLICT = 'This note was changed on another device after you opened it, so your save was not applied. Your text is still in the editor: copy it, close, reopen the note and apply your change to the newer version.'
