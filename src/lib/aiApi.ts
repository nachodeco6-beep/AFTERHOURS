/**
 * Client of the AI Worker (worker-ai/): POST /generate and GET /quota.
 * Pure apart from the transport handed in (base URL and fetch), so it can be
 * tested without a browser and without the Worker. Reading the env is
 * aiConfig.ts's job; this file never touches import.meta.env.
 */
import type {
  AiErrorBody,
  AiErrorCode,
  Brandbook,
  GenerateRequest,
  GenerateResponse,
  LogoNombreRequest,
  LogoNombreResponse,
  LogoRequest,
  LogoResponse,
  QuotaInfo,
} from '../../shared/types.ts'
import { MOODS, type Mood } from '../data/moods.ts'
import { PALETTES } from '../data/palettes.ts'
import { leerContornos, leerOpcion, opcionEditable, tratamientoFijo } from './logoShape.ts'
import { pairById } from './pairing.ts'
import type { KeyValue } from './saved.ts'

/**
 * The Worker holds a quota reservation for QUOTA_HOLD_MS (35 s) at most: a
 * request older than that is already dead on the server, so the client waits
 * just a little longer before giving up.
 */
export const AI_CLIENT_TIMEOUT_MS = 36_000

/**
 * /logo is synchronous with a Worker budget of 90 s (LOGO_TIMEOUT_BUDGET_MS, worker-ai/wrangler.toml) and holds the
 * reservation for 120 s: the client waits longer than the budget, with a margin (PROVISIONAL, Claude, 30/11).
 * tests/aiApi.test.ts reads the budget from the toml and fails if this isn't above it by 5 s.
 */
export const LOGO_CLIENT_TIMEOUT_MS = 100_000

/**
 * /logo-nombre is 3 calls to /nombre together, with a Worker budget of 15 s (NOMBRE_TIMEOUT_BUDGET_MS, worker-ai/wrangler.toml):
 * the client waits that plus 5 s (PROVISIONAL, Claude, 30/11). tests/aiApi.test.ts reads the budget from the toml and fails
 * if this is not the budget plus 5 s.
 */
export const NOMBRE_CLIENT_TIMEOUT_MS = 20_000

export type AiFailureCode = AiErrorCode | 'network' | 'bad_response' | 'not_configured' | 'timeout'

/**
 * What the visitor reads when the time to ask for the logo of a proposal is over: the 403 `logo_token_invalid` of /logo and of
 * /logo-nombre, and the state `token-vencido` of the logo. The wording is Nacho's (30/11). Exported so the UI shows the same
 * text for the state as for the error.
 */
export const MENSAJE_LOGO_VENCIDO =
  'Se venció el tiempo para pedir el logo de esta propuesta. Generá la propuesta de nuevo para pedirlo (usa uno de tus intentos). No se descontó tu logo del día.'

/** What the visitor reads, per error code. The final wording is Nacho's (W3b). */
const MESSAGES: Record<AiFailureCode, string> = {
  invalid_params: 'El concepto tiene que tener entre 3 y 500 caracteres.',
  origin_not_allowed: 'La IA no acepta pedidos desde esta página. Revisá ALLOWED_ORIGINS en el Worker.',
  not_found: 'La IA no reconoce este pedido. Revisá la dirección configurada.',
  method_not_allowed: 'La IA no reconoce este pedido. Revisá la dirección configurada.',
  missing_key: 'El Worker de IA no tiene cargada su clave. Revisá la configuración.',
  missing_config: 'Al Worker de IA le falta configuración. Revisá sus variables.',
  ai_invalid_output: 'La IA no logró armar una propuesta válida. Probá de nuevo en un rato.',
  ai_unavailable: 'La IA no está disponible en este momento. El resto de la página sigue andando.',
  logo_token_invalid: MENSAJE_LOGO_VENCIDO,
  captcha_failed: 'No pudimos verificar que sos una persona. Recargá la página y probá de nuevo.',
  quota_exceeded: 'Usaste tus generaciones de hoy.',
  global_limit: 'La IA llegó a su límite diario. El resto de la página sigue andando.',
  network: 'No pudimos conectarnos con la IA. Revisá tu conexión e intentá de nuevo.',
  bad_response: 'La IA respondió algo inesperado. Intentá de nuevo.',
  not_configured: 'La IA todavía no está conectada.',
  timeout: 'La IA tardó demasiado en responder. Probá de nuevo en un rato.',
}

export class AiFailure extends Error {
  readonly code: AiFailureCode
  /** Attempts left, when the Worker said so (it may not know: null). */
  readonly remaining: number | null
  /** ISO in UTC: when the next attempt comes back. */
  readonly resetAt: string | null

  constructor(code: AiFailureCode, quota: Partial<QuotaInfo> = {}) {
    super(MESSAGES[code])
    this.code = code
    this.remaining = typeof quota.remaining === 'number' ? quota.remaining : null
    this.resetAt = typeof quota.resetAt === 'string' ? quota.resetAt : null
  }
}

/** Base URL and fetch handed in (the app passes aiConfig's URL and the browser's fetch). */
export interface AiTransport {
  baseUrl: string | null
  fetchFn?: typeof fetch
  /** Tests shorten it; the app keeps the default. */
  timeoutMs?: number
}

// ─── Defensive checks of what the Worker answers ────────────────────────────

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): v is string => typeof v === 'string'
const phraseList = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.every((s) => str(s) && s.trim() !== '')

/**
 * A brandbook this version of the web can apply: right shape and, above all,
 * pair_id and palette_id that exist in *this* catalogue (an older deploy may
 * not know ids a newer Worker chose).
 */
export function isUsableBrandbook(v: unknown): v is Brandbook {
  return (
    isObj(v) &&
    str(v.mood) &&
    MOODS.includes(v.mood as Mood) &&
    typeof v.pair_id === 'number' &&
    pairById(v.pair_id) !== undefined &&
    str(v.palette_id) &&
    PALETTES.some((p) => p.id === v.palette_id) &&
    phraseList(v.concepts) &&
    phraseList(v.search_queries) &&
    phraseList(v.applications) &&
    str(v.rationale) &&
    v.rationale.trim() !== ''
  )
}

const quotaOf = (v: Record<string, unknown>): Partial<QuotaInfo> => ({
  remaining: typeof v.remaining === 'number' ? v.remaining : undefined,
  resetAt: str(v.resetAt) ? v.resetAt : v.resetAt === null ? null : undefined,
})

function errorOf(body: unknown): AiErrorBody['error'] | null {
  const err = isObj(body) && isObj(body.error) ? body.error : null
  return err && str(err.code) && err.code in MESSAGES ? (err as unknown as AiErrorBody['error']) : null
}

// ─── Requests ───────────────────────────────────────────────────────────────

/**
 * fetch with this client's rules: not_configured without a URL, network on a
 * connection error, timeout past timeoutMs. An abort by the caller rethrows.
 */
async function request(path: string, init: RequestInit, t: AiTransport, signal?: AbortSignal): Promise<Response> {
  if (!t.baseUrl) throw new AiFailure('not_configured')
  const fetchFn = t.fetchFn ?? fetch
  const ac = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    ac.abort()
  }, t.timeoutMs ?? AI_CLIENT_TIMEOUT_MS)
  const onAbort = () => ac.abort()
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    return await fetchFn(`${t.baseUrl}${path}`, { ...init, signal: ac.signal })
  } catch (err) {
    if (signal?.aborted) throw err
    throw new AiFailure(timedOut ? 'timeout' : 'network')
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

/** Reads an error answer; res is known not-ok. */
async function failureOf(res: Response): Promise<AiFailure> {
  const body: unknown = await res.json().catch(() => null)
  const err = errorOf(body)
  if (err) return new AiFailure(err.code, quotaOf(body as Record<string, unknown>))
  // no error body we know: the status says what it can. 502/503/504 is Cloudflare's edge or the Worker being down, not a broken answer.
  if (res.status === 429) return new AiFailure('quota_exceeded')
  return new AiFailure(res.status === 502 || res.status === 503 || res.status === 504 ? 'ai_unavailable' : 'bad_response')
}

/** A count of attempts left: a whole number, not negative (the Worker never says anything else). */
const esCupo = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0

/**
 * One generation. Resolves with the Worker's answer (a brandbook, or
 * fuera_de_tema when the request isn't a brand, D16); throws AiFailure for
 * everything else. Every call needs a fresh turnstileToken, retries too.
 */
export async function generate(req: GenerateRequest, t: AiTransport, signal?: AbortSignal): Promise<GenerateResponse> {
  const res = await request(
    '/generate',
    { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(req) },
    t,
    signal,
  )
  if (!res.ok) throw await failureOf(res)
  const body: unknown = await res.json().catch(() => null)
  if (!isObj(body)) throw new AiFailure('bad_response')
  if ('brandbook' in body) {
    if (!isUsableBrandbook(body.brandbook)) throw new AiFailure('bad_response')
    return body as unknown as GenerateResponse
  }
  if (body.fuera_de_tema === true) return body as unknown as GenerateResponse
  throw new AiFailure('bad_response')
}

/**
 * The options /logo answers, or null if the web can't use them. The Worker already guarantees all of this, so a
 * failure here means the contract broke: it is a bad_response, never a silent fix. Every SVG has to open in the
 * editor (svg_editable, black, inside the node cap of its logo), and 1 to 4 options come with the logo quota.
 */
function usableLogoResponse(body: Record<string, unknown>, logo: LogoRequest['logo']): LogoResponse | null {
  const raw = body.opciones
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 4) return null
  const opciones = raw.map(leerOpcion)
  // each one opens in the editor and has the texture that was asked for; no two are the same (the page keys them by fingerprint)
  if (opciones.some((o) => o === null || o.textura !== logo.texture || !opcionEditable(o, logo))) return null
  if (new Set(opciones.map((o) => o?.dhash)).size !== opciones.length) return null
  if (body.backend !== 'workers-ai' && body.backend !== 'modal') return null
  if (body.grillas !== 1 && body.grillas !== 2) return null
  if (!esCupo(body.remaining) || !(str(body.resetAt) || body.resetAt === null)) return null
  return { opciones: opciones as LogoResponse['opciones'], backend: body.backend, grillas: body.grillas, remaining: body.remaining, resetAt: body.resetAt }
}

/**
 * One logo: the options for the `logo` of a brandbook. The logo_token goes in the body, like everything else of the
 * request: never in the URL. Every call needs a fresh turnstileToken. remaining/resetAt of the answer (and of its
 * errors) are the logo quota, not the text one.
 */
export async function generateLogo(req: LogoRequest, t: AiTransport, signal?: AbortSignal): Promise<LogoResponse> {
  const res = await request(
    '/logo',
    { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(req) },
    { ...t, timeoutMs: t.timeoutMs ?? LOGO_CLIENT_TIMEOUT_MS },
    signal,
  )
  if (!res.ok) throw await failureOf(res)
  const body: unknown = await res.json().catch(() => null)
  const usable = isObj(body) ? usableLogoResponse(body, req.logo) : null
  if (!usable) throw new AiFailure('bad_response')
  return usable
}

/**
 * The 4 contours /logo-nombre answers (name, tagline, and the name and the text of the seal), or null if the web can't use them
 * (the Worker already checks the same: a failure here is a broken contract). The seal is always drawn with the fixed treatment
 * of `textos` (mayusculas-amplio, Nacho 30/11): one with another treatment is not taken.
 */
function usableLogoNombreResponse(body: Record<string, unknown>): LogoNombreResponse | null {
  const nombre = leerContornos(body.nombre)
  const tagline = leerContornos(body.tagline)
  const selloNombre = leerContornos(body.sello_nombre)
  const sello = leerContornos(body.sello)
  if (nombre === null || tagline === null || selloNombre === null || sello === null) return null
  for (const [rol, c] of [['sello_nombre', selloNombre], ['sello', sello]] as const) {
    const fijo = tratamientoFijo(rol)
    if (fijo !== null && c.tratamiento !== fijo) return null
  }
  if (!esCupo(body.remaining) || !(str(body.resetAt) || body.resetAt === null)) return null
  return { nombre, tagline, sello_nombre: selloNombre, sello, remaining: body.remaining, resetAt: body.resetAt }
}

/**
 * The name, tagline and seal of a logo outlined (step 12c). Same rules as generateLogo: the logo_token goes in the body,
 * never in the URL, and every call needs a fresh turnstileToken. The texts are not in the request: the Worker takes them
 * from the signed `logo`. remaining/resetAt of the answer (and of its errors) are the quota of this endpoint.
 */
export async function generateLogoNombre(req: LogoNombreRequest, t: AiTransport, signal?: AbortSignal): Promise<LogoNombreResponse> {
  const res = await request(
    '/logo-nombre',
    { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(req) },
    { ...t, timeoutMs: t.timeoutMs ?? NOMBRE_CLIENT_TIMEOUT_MS },
    signal,
  )
  if (!res.ok) throw await failureOf(res)
  const body: unknown = await res.json().catch(() => null)
  const usable = isObj(body) ? usableLogoNombreResponse(body) : null
  if (!usable) throw new AiFailure('bad_response')
  return usable
}

/**
 * When a logo_token expires (ms since epoch), read from the token itself: `v1.<expiry in ms>.<HMAC>`. The web can't
 * verify the signature (that is the Worker's), so this is only to know early that asking again would be refused.
 * Null if it doesn't look like a token.
 */
export function tokenVenceEn(token: string): number | null {
  const m = /^v1\.([0-9]{1,15})\.[^.]+$/.exec(token)
  return m ? Number(m[1]) : null
}

/** The attempts left, without spending one. */
export async function getQuota(clientId: string, t: AiTransport, signal?: AbortSignal): Promise<QuotaInfo> {
  const res = await request(`/quota?clientId=${encodeURIComponent(clientId)}`, { headers: { Accept: 'application/json' } }, t, signal)
  if (!res.ok) throw await failureOf(res)
  const body: unknown = await res.json().catch(() => null)
  if (!isObj(body) || typeof body.remaining !== 'number' || !(str(body.resetAt) || body.resetAt === null)) throw new AiFailure('bad_response')
  return { remaining: body.remaining, resetAt: body.resetAt }
}

// ─── clientId ───────────────────────────────────────────────────────────────

export const CLIENT_ID_KEY = 'afterhours.clientId'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Kept for the visit when there's no storage, so retries count as one browser. */
let visitId: string | null = null

/**
 * The browser's random id for the free quota (the Worker only takes a UUID).
 * Stored once in localStorage; without storage, one id per visit.
 */
export function getClientId(storage: KeyValue | null): string {
  if (storage) {
    try {
      const stored = storage.getItem(CLIENT_ID_KEY)
      if (stored && UUID.test(stored)) return stored
      const fresh = crypto.randomUUID()
      storage.setItem(CLIENT_ID_KEY, fresh)
      return fresh
    } catch {
      // fall through to the per-visit id
    }
  }
  visitId ??= crypto.randomUUID()
  return visitId
}
