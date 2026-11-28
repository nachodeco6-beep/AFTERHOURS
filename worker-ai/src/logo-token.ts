/**
 * The signature of the `logo` (W6, step 9). /generate signs the logo it validated and answers it as `logo_token`; /logo
 * only spends image calls on a logo that comes back unchanged and in time. Without it, anyone could use the image
 * quota with a prompt of their own (plan_W6.md, section 7).
 *
 *   token   = "v1." + exp + "." + base64url(HMAC-SHA256(LOGO_SIGNING_SECRET, message))
 *   message = "afterhours-logo-v1\n" + exp + "\n" + canonical JSON of the logo
 *
 * `exp` is an epoch in ms. The canonical JSON has exactly the 10 fields of the schema, in its order, all of them text:
 * a logo with a field more or less, or one that is not text, has no canonical form and never verifies. The comparison
 * is crypto.subtle.verify, which takes constant time. LOGO_SIGNING_SECRET is its own secret, not IP_HASH_SECRET.
 */
import type { Logo } from '../../shared/types.ts'

export const LOGO_CAMPOS = [
  'brand_name',
  'subject',
  'style',
  'stroke',
  'shape',
  'detail',
  'texture',
  'tratamiento_texto',
  'texto_sello',
  'tagline',
] as const satisfies readonly (keyof Logo)[]

const VERSION = 'v1'
const CONTEXTO = 'afterhours-logo-v1'
const TOKEN_RE = /^v1\.([1-9]\d{0,15})\.([A-Za-z0-9_-]{43})$/

/** The canonical JSON of the logo, or null if it isn't exactly the 10 text fields. */
export function logoCanonico(logo: unknown): string | null {
  if (typeof logo !== 'object' || logo === null || Array.isArray(logo)) return null
  const keys = Object.keys(logo)
  if (keys.length !== LOGO_CAMPOS.length) return null
  const record = logo as Record<string, unknown>
  const ordenado: Record<string, string> = {}
  for (const campo of LOGO_CAMPOS) {
    if (!Object.hasOwn(record, campo) || typeof record[campo] !== 'string') return null
    ordenado[campo] = record[campo] as string
  }
  return JSON.stringify(ordenado)
}

const encoder = new TextEncoder()

function clave(secret: string, uso: 'sign' | 'verify'): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [uso])
}

const mensaje = (exp: number, canonico: string): Uint8Array => encoder.encode(`${CONTEXTO}\n${exp}\n${canonico}`)

function base64url(bytes: ArrayBuffer): string {
  let binary = ''
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function desdeBase64url(text: string): Uint8Array {
  const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(binary, (char) => char.charCodeAt(0))
}

/** Signs a logo that already passed the validator. Throws if it has no canonical form: that would be a bug of ours. */
export async function firmarLogo(logo: Logo, secret: string, ahora: number, ttlMs: number): Promise<string> {
  const canonico = logoCanonico(logo)
  if (canonico === null) throw new Error('firmarLogo: el logo no tiene los 10 campos de texto del schema')
  const exp = ahora + ttlMs
  const firma = await crypto.subtle.sign('HMAC', await clave(secret, 'sign'), mensaje(exp, canonico))
  return `${VERSION}.${exp}.${base64url(firma)}`
}

export type VerificacionLogo = { ok: true; logo: Logo } | { ok: false; motivo: 'logo' | 'token' | 'vencido' | 'firma' }

/** The motive is for the log only: the answer to the user is the same 403 in every case. */
export async function verificarLogo(logo: unknown, token: unknown, secret: string, ahora: number): Promise<VerificacionLogo> {
  const canonico = logoCanonico(logo)
  if (canonico === null) return { ok: false, motivo: 'logo' }
  const match = typeof token === 'string' ? TOKEN_RE.exec(token) : null
  if (!match) return { ok: false, motivo: 'token' }
  const exp = Number(match[1])
  if (!Number.isSafeInteger(exp)) return { ok: false, motivo: 'token' }
  if (exp <= ahora) return { ok: false, motivo: 'vencido' }
  const valida = await crypto.subtle.verify('HMAC', await clave(secret, 'verify'), desdeBase64url(match[2]), mensaje(exp, canonico))
  return valida ? { ok: true, logo: JSON.parse(canonico) as Logo } : { ok: false, motivo: 'firma' }
}
