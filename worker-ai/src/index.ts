/**
 * AFTERHOURS AI Worker.
 *
 *   POST /generate { concept, clientId, turnstileToken }
 *     -> { brandbook, model, latency_ms, tokens_in, tokens_out, tokens_thoughts, remaining, resetAt }
 *     -> { fuera_de_tema: true, model, ... } if it isn't a brand (D16): the same, without a brandbook
 *     (with a brandbook it also carries logo_token: the signature of brandbook.logo)
 *   POST /logo { clientId, turnstileToken, logo, logo_token }
 *     -> { opciones (1 to 4), backend, grillas, remaining, resetAt } (W6, step 9; the quota is the logo one)
 *   POST /logo-nombre { clientId, turnstileToken, logo, logo_token, par_titular, par_texto }
 *     -> { nombre, tagline, sello_nombre, sello, remaining, resetAt } (W6, step 12c; contours from /nombre of modal-logo; its own quota)
 *   GET /quota?clientId= -> { remaining, resetAt }
 *
 * The secrets live in GEMINI_API_KEY, TURNSTILE_SECRET_KEY, IP_HASH_SECRET, LOGO_SIGNING_SECRET, MODAL_KEY and
 * MODAL_SECRET. The endpoints only answer requests whose Origin is listed in ALLOWED_ORIGINS; `/` is an open status check.
 */
import SCHEMA from '../../shared/ai/brandbook.schema.json'
import TEMPLATE from '../../shared/ai/brandbook_system_prompt_v4.md'
import type { AiErrorBody, AiErrorCode, GenerateResponse, LogoNombreResponse, LogoResponse, QuotaInfo } from '../../shared/types.ts'
import PLANTILLAS from '../../shared/ai/logo_plantillas.json'
import { PALETTES } from '../../src/data/palettes.ts'
import { TYPE_PAIRS } from '../../src/data/typePairs.ts'
import { toGeminiSchema } from './gemini.ts'
import { generate, MAX_CALLS_PER_GENERATION } from './generate.ts'
import type { Generation, GenerationSettings } from './generate.ts'
import { ipKey, isClientId } from './identity.ts'
import { LimitsClient } from './limits-do.ts'
import type { LedgerName } from './limits-do.ts'
import type { Limits, Settlement, Who } from './limits.ts'
import { generarLogo, LOGO_HOLD_MARGIN_MS, LOGO_MAX_LLAMADAS_IMAGEN, logoSettings } from './logo.ts'
import type { LogoEnv, LogoResult } from './logo.ts'
import { armarPedidos, NOMBRE_HOLD_MARGIN_MS, NOMBRE_LLAMADAS, nombreSettings, pedirNombres, planDeTextos } from './logo-nombre.ts'
import type { NombreEnv, NombreResult } from './logo-nombre.ts'
import { firmarLogo, verificarLogo } from './logo-token.ts'
import { renderSystemPrompt } from './prompt.ts'
import { verifyTurnstile } from './turnstile.ts'

export { LimitsDO } from './limits-do.ts'

export interface Env extends LogoEnv, NombreEnv {
  /** HMAC of logo_token (W6). Its own secret: not IP_HASH_SECRET */
  LOGO_SIGNING_SECRET?: string
  /** How long a logo_token lasts (7 days, PROVISIONAL) */
  LOGO_TOKEN_TTL_MS?: string
  /** Valid logos per browser in the rolling window (D6: 1) */
  LOGO_PER_24H?: string
  LOGO_IP_PER_DAY?: string
  /** IMAGE calls per UTC day (Workers AI and Modal /generar, failed ones too). At least LOGO_MAX_LLAMADAS_IMAGEN */
  LOGO_GLOBAL_PER_DAY?: string
  /** How long a logo reservation lasts if nobody settles it. At least LOGO_TIMEOUT_BUDGET_MS + LOGO_HOLD_MARGIN_MS (10 s) */
  LOGO_HOLD_MS?: string
  GEMINI_API_KEY?: string
  GEMINI_MODEL?: string
  GEMINI_FALLBACK_MODEL?: string
  ALLOWED_ORIGINS?: string
  AI_TIMEOUT_BUDGET_MS?: string
  AI_ATTEMPT_TIMEOUT_MS?: string
  AI_MIN_ATTEMPT_MS?: string
  AI_BACKOFF_BASE_MS?: string
  AI_MAX_OUTPUT_TOKENS?: string
  LIMITS?: DurableObjectNamespace
  FREE_PER_24H?: string
  IP_PER_DAY?: string
  GLOBAL_PER_DAY?: string
  QUOTA_HOLD_MS?: string
  TURNSTILE_SECRET_KEY?: string
  IP_HASH_SECRET?: string
}

const DEFAULT_ORIGINS = ['https://nachodeco6-beep.github.io', 'http://localhost:5173']
const CONCEPT_MIN = 3
const CONCEPT_MAX = 500
const BRAND_NAME_MAX = 40

// Built once per isolate: a broken template fails at startup, not on a user's request.
const SYSTEM_PROMPT = renderSystemPrompt(TEMPLATE, TYPE_PAIRS, PALETTES)
const RESPONSE_SCHEMA = toGeminiSchema(SCHEMA)
const CATALOG = { pairs: TYPE_PAIRS, palettes: PALETTES }
const PAIR_IDS: ReadonlySet<number> = new Set(TYPE_PAIRS.map((pair) => pair.id))

// ─── Responses ──────────────────────────────────────────────────────────────

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  })
}

function fail(
  code: AiErrorCode,
  status: number,
  message: string,
  { upstreamStatus, quota }: { upstreamStatus?: number; quota?: QuotaInfo } = {},
): Response {
  const body: AiErrorBody = {
    error: { code, message, ...(upstreamStatus === undefined ? {} : { upstreamStatus }) },
    ...quota,
  }
  return json(body, status)
}

function allowedOrigins(env: Env): string[] {
  const list = (env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean)
  return list.length ? list : DEFAULT_ORIGINS
}

function withCors(response: Response, origin: string | null): Response {
  const res = new Response(response.body, response)
  if (origin) res.headers.set('Access-Control-Allow-Origin', origin)
  res.headers.append('Vary', 'Origin')
  return res
}

// ─── Configuration ──────────────────────────────────────────────────────────

function positiveInt(raw: string | undefined): number | null {
  const text = raw?.trim() ?? ''
  if (!/^\d+$/.test(text)) return null
  const value = Number(text)
  return value > 0 ? value : null
}

const missingNames = (checks: [string, unknown][]): string[] =>
  checks.filter(([, value]) => value === null).map(([name]) => name)

/** D9: the numbers live in the environment, so there are no defaults to fall back to. */
function readSettings(env: Env, apiKey: string): GenerationSettings | { missing: string[] } {
  const model = env.GEMINI_MODEL?.trim() || null
  const budgetMs = positiveInt(env.AI_TIMEOUT_BUDGET_MS)
  const attemptTimeoutMs = positiveInt(env.AI_ATTEMPT_TIMEOUT_MS)
  const minAttemptMs = positiveInt(env.AI_MIN_ATTEMPT_MS)
  const backoffBaseMs = positiveInt(env.AI_BACKOFF_BASE_MS)
  const maxOutputTokens = positiveInt(env.AI_MAX_OUTPUT_TOKENS)
  if (
    model === null ||
    budgetMs === null ||
    attemptTimeoutMs === null ||
    minAttemptMs === null ||
    backoffBaseMs === null ||
    maxOutputTokens === null
  ) {
    return {
      missing: missingNames([
        ['GEMINI_MODEL', model],
        ['AI_TIMEOUT_BUDGET_MS', budgetMs],
        ['AI_ATTEMPT_TIMEOUT_MS', attemptTimeoutMs],
        ['AI_MIN_ATTEMPT_MS', minAttemptMs],
        ['AI_BACKOFF_BASE_MS', backoffBaseMs],
        ['AI_MAX_OUTPUT_TOKENS', maxOutputTokens],
      ]),
    }
  }
  const fallbackModel = env.GEMINI_FALLBACK_MODEL?.trim() || null
  return { apiKey, model, fallbackModel, budgetMs, attemptTimeoutMs, minAttemptMs, backoffBaseMs, maxOutputTokens }
}

interface LimitsAccess {
  client: LimitsClient
  ipSecret: string
}

type NumericVar = { [K in keyof Env]-?: Env[K] extends string | undefined ? K : never }[keyof Env]

interface LedgerSpec {
  ledger: LedgerName
  perClient: NumericVar
  perIp: NumericVar
  global: NumericVar
  hold: NumericVar
  budget: NumericVar
  /** How much longer than the budget a reservation has to last, at least: the one at which it would expire mid-request is refused */
  holdMarginMs: number
  /** The worst case of one request: what a reservation sets aside on the global cap */
  callsPerGeneration: number
}

const TEXT_LEDGER: LedgerSpec = {
  ledger: 'texto',
  perClient: 'FREE_PER_24H',
  perIp: 'IP_PER_DAY',
  global: 'GLOBAL_PER_DAY',
  hold: 'QUOTA_HOLD_MS',
  budget: 'AI_TIMEOUT_BUDGET_MS',
  holdMarginMs: 1,
  callsPerGeneration: MAX_CALLS_PER_GENERATION,
}

/** W6, step 9: its own attempts (D6: 1 logo a day) and a global cap in image calls. */
const LOGO_LEDGER: LedgerSpec = {
  ledger: 'logo',
  perClient: 'LOGO_PER_24H',
  perIp: 'LOGO_IP_PER_DAY',
  global: 'LOGO_GLOBAL_PER_DAY',
  hold: 'LOGO_HOLD_MS',
  budget: 'LOGO_TIMEOUT_BUDGET_MS',
  holdMarginMs: LOGO_HOLD_MARGIN_MS,
  callsPerGeneration: LOGO_MAX_LLAMADAS_IMAGEN,
}

/** W6, step 12c: its own attempts and a global cap in calls to /nombre (3 per request). PROVISIONAL values: P2 is open. */
const NOMBRE_LEDGER: LedgerSpec = {
  ledger: 'nombre',
  perClient: 'NOMBRE_PER_24H',
  perIp: 'NOMBRE_IP_PER_DAY',
  global: 'NOMBRE_GLOBAL_PER_DAY',
  hold: 'NOMBRE_HOLD_MS',
  budget: 'NOMBRE_TIMEOUT_BUDGET_MS',
  holdMarginMs: NOMBRE_HOLD_MARGIN_MS,
  callsPerGeneration: NOMBRE_LLAMADAS,
}

/**
 * A value that can't work counts as broken, so it is reported instead of failing later: a cap
 * below one generation's worst case would never open, and a hold shorter than the budget plus its
 * margin would expire while the generation is still running (the text ledger asks for 1 ms more than
 * the budget; the logo one, for 10 s).
 */
function readLedger(env: Env, spec: LedgerSpec): LimitsAccess | { missing: string[] } {
  const perClient = positiveInt(env[spec.perClient])
  const perIp = positiveInt(env[spec.perIp])
  const rawGlobal = positiveInt(env[spec.global])
  const globalCalls = rawGlobal !== null && rawGlobal >= spec.callsPerGeneration ? rawGlobal : null
  const rawHold = positiveInt(env[spec.hold])
  const holdMs = rawHold !== null && rawHold >= (positiveInt(env[spec.budget]) ?? 0) + spec.holdMarginMs ? rawHold : null
  const namespace = env.LIMITS ?? null
  const ipSecret = env.IP_HASH_SECRET?.trim() || null
  if (perClient === null || perIp === null || globalCalls === null || holdMs === null || namespace === null || ipSecret === null) {
    return {
      missing: missingNames([
        [spec.perClient, perClient],
        [spec.perIp, perIp],
        [spec.global, globalCalls],
        [spec.hold, holdMs],
        ['LIMITS', namespace],
        ['IP_HASH_SECRET', ipSecret],
      ]),
    }
  }
  const limits: Limits = { perClient, perIp, globalCalls, holdMs, callsPerGeneration: spec.callsPerGeneration }
  return { client: new LimitsClient(namespace, limits, spec.ledger), ipSecret }
}

const readLimits = (env: Env) => readLedger(env, TEXT_LEDGER)

/**
 * What signs and verifies logo_token (W6, step 9). Its own secret: one equal to IP_HASH_SECRET counts as broken (the same
 * value loaded twice by mistake), and it is reported by name without ever showing either value.
 */
function readLogoSigning(env: Env): { secret: string; ttlMs: number } | { missing: string[] } {
  const raw = env.LOGO_SIGNING_SECRET?.trim() || null
  const secret = raw !== null && raw !== (env.IP_HASH_SECRET?.trim() || null) ? raw : null
  const ttlMs = positiveInt(env.LOGO_TOKEN_TTL_MS)
  if (secret === null || ttlMs === null) {
    return { missing: missingNames([['LOGO_SIGNING_SECRET', secret], ['LOGO_TOKEN_TTL_MS', ttlMs]]) }
  }
  return { secret, ttlMs }
}

// ─── Log ────────────────────────────────────────────────────────────────────

/**
 * One line per request that reached Gemini, whatever the outcome: it is what P2 and P3 calculate
 * the real cost from. Never holds the concept, the key, the clientId or the IP.
 *
 * Tokens: tokens_out already includes tokens_thoughts, which is how it gets billed. In the lab,
 * tokens_out does not include them, so the comparable number here is tokens_out_no_thoughts.
 * unmetered_calls are the calls cut off by a timeout or a network error: they report 0 tokens
 * though they may have spent some, so if it is above 0 the totals are a lower bound.
 */
function logGeneration({ result, rounds, calls }: Generation, totalMs: number, settlement: Settlement | null): void {
  const sum = (field: 'tokens_in' | 'tokens_out' | 'tokens_thoughts') => calls.reduce((acc, call) => acc + call[field], 0)
  console.log(
    JSON.stringify({
      event: 'generate',
      outcome: !result.ok ? result.code : 'brandbook' in result.response ? 'ok' : 'fuera_de_tema',
      model: result.ok ? result.response.model : null,
      upstream_status: result.ok ? null : (result.upstreamStatus ?? null),
      rounds,
      gemini_calls: calls.length,
      unmetered_calls: calls.filter((call) => typeof call.outcome !== 'number').length,
      tokens_in: sum('tokens_in'),
      tokens_out: sum('tokens_out'),
      tokens_thoughts: sum('tokens_thoughts'),
      tokens_out_no_thoughts: sum('tokens_out') - sum('tokens_thoughts'),
      charged: settlement?.outcome === 'charged',
      global_calls_today: settlement?.globalCallsToday ?? null,
      total_ms: totalMs,
      calls,
    }),
  )
}

/**
 * One line per /logo request that reached an image backend or /procesar, whatever the outcome (W6, step 9).
 * Never the concept, the logo (its subject or name), the token, the clientId, the IP, a URL or a key: `llamadas` only
 * carries backend, model, result, codes and times (src/logo-image.ts and src/logo.ts).
 */
function logLogo(resultado: LogoResult, totalMs: number, settlement: Settlement | null): void {
  console.log(
    JSON.stringify({
      event: 'logo',
      outcome: resultado.kind,
      backend: 'backend' in resultado ? resultado.backend : null,
      grillas: 'grillas' in resultado ? resultado.grillas : null,
      opciones: resultado.kind === 'ok' ? resultado.opciones.length : 0,
      llamadas_imagen: resultado.llamadasImagen,
      charged: settlement?.outcome === 'charged',
      global_calls_today: settlement?.globalCallsToday ?? null,
      total_ms: totalMs,
      llamadas: resultado.llamadas,
    }),
  )
}

/**
 * One line per /logo-nombre request that reached Modal, whatever the outcome (W6, step 12c). Never the texts (name, tagline,
 * seal), the logo, the token, the clientId, the IP, a URL or a key: `llamadas` only carries role, result, code and time.
 */
function logNombre(resultado: NombreResult, totalMs: number, settlement: Settlement | null): void {
  console.log(
    JSON.stringify({
      event: 'logo_nombre',
      outcome: resultado.kind,
      charged: settlement?.outcome === 'charged',
      global_calls_today: settlement?.globalCallsToday ?? null,
      total_ms: totalMs,
      llamadas: resultado.llamadas,
    }),
  )
}

// ─── Handlers ───────────────────────────────────────────────────────────────

interface GenerateBody {
  concept?: unknown
  brandName?: unknown
  clientId?: unknown
  turnstileToken?: unknown
}

interface LogoBody {
  clientId?: unknown
  turnstileToken?: unknown
  logo?: unknown
  logo_token?: unknown
}

interface LogoNombreBody extends LogoBody {
  par_titular?: unknown
  par_texto?: unknown
}

async function readBody<T extends object>(request: Request): Promise<T | null> {
  try {
    const body: unknown = await request.json()
    return typeof body === 'object' && body !== null ? (body as T) : null
  } catch {
    return null
  }
}

/** The trimmed concept, or null if it isn't a usable one. */
function readConcept(body: GenerateBody): string | null {
  if (typeof body.concept !== 'string') return null
  const concept = body.concept.trim()
  const length = [...concept].length
  return length >= CONCEPT_MIN && length <= CONCEPT_MAX ? concept : null
}

/**
 * The trimmed brandName; undefined when the request has none; null if it isn't a usable one. No control characters:
 * it goes into the message the model reads, on its own line.
 */
function readBrandName(body: GenerateBody): string | undefined | null {
  if (body.brandName === undefined) return undefined
  if (typeof body.brandName !== 'string') return null
  const name = body.brandName.trim()
  const length = [...name].length
  return length >= 1 && length <= BRAND_NAME_MAX && !/\p{Cc}/u.test(name) ? name : null
}

const CLIENT_ID_MESSAGE = 'El campo «clientId» tiene que ser un UUID.'

async function whoIsAsking(request: Request, clientId: string, ipSecret: string): Promise<Who> {
  return { clientId, ipKey: await ipKey(request.headers.get('CF-Connecting-IP'), ipSecret) }
}

/** For answers that refuse the request anyway: without the ledger they just go out without a quota. */
async function quotaIfAvailable(client: LimitsClient, who: Who): Promise<QuotaInfo | undefined> {
  try {
    return await client.peek(who)
  } catch (error) {
    console.error('afterhours-ai: no se pudo leer el cupo', error)
    return undefined
  }
}

async function handleGenerate(request: Request, env: Env): Promise<Response> {
  const body = await readBody<GenerateBody>(request)
  if (!isClientId(body?.clientId)) return fail('invalid_params', 400, CLIENT_ID_MESSAGE)

  const apiKey = env.GEMINI_API_KEY?.trim()
  if (!apiKey) return fail('missing_key', 500, 'Falta cargar el secreto GEMINI_API_KEY en el Worker.')

  const settings = readSettings(env, apiKey)
  const access = readLimits(env)
  const signing = readLogoSigning(env)
  const turnstileSecret = env.TURNSTILE_SECRET_KEY?.trim() || null
  if ('missing' in settings || 'missing' in access || 'missing' in signing || turnstileSecret === null) {
    const missing = [
      ...('missing' in settings ? settings.missing : []),
      ...('missing' in access ? access.missing : []),
      ...('missing' in signing ? signing.missing : []),
      ...(turnstileSecret === null ? ['TURNSTILE_SECRET_KEY'] : []),
    ]
    return fail('missing_config', 500, `Faltan o no son válidas estas variables del Worker: ${missing.join(', ')}.`)
  }

  const { client } = access
  const who = await whoIsAsking(request, body.clientId, access.ipSecret)

  const concept = readConcept(body)
  if (concept === null) {
    return fail('invalid_params', 400, `El campo «concept» tiene que ser un texto de entre ${CONCEPT_MIN} y ${CONCEPT_MAX} caracteres.`, {
      quota: await quotaIfAvailable(client, who),
    })
  }

  const brandName = readBrandName(body)
  if (brandName === null) {
    return fail('invalid_params', 400, `El campo «brandName» tiene que ser un texto de entre 1 y ${BRAND_NAME_MAX} caracteres, en una línea.`, {
      quota: await quotaIfAvailable(client, who),
    })
  }

  const captcha = await verifyTurnstile(body.turnstileToken, turnstileSecret, request.headers.get('CF-Connecting-IP'))
  if (!captcha.ok) {
    console.error(JSON.stringify({ event: 'captcha_failed', reason: captcha.reason }))
    return fail('captcha_failed', 403, 'No pudimos verificar que sos una persona. Probá de nuevo.', {
      quota: await quotaIfAvailable(client, who),
    })
  }

  // If the ledger fails this throws, on purpose: without it, Gemini is not called.
  const reservation = await client.reserve(who)
  if (!reservation.ok) {
    return reservation.code === 'global_limit'
      ? fail('global_limit', 429, 'La IA llegó a su límite de hoy. La app sigue funcionando en modo clásico.', { quota: reservation.quota })
      : fail('quota_exceeded', 429, 'Ya usaste tus intentos de IA por ahora. La app sigue funcionando en modo clásico.', { quota: reservation.quota })
  }

  const started = Date.now()
  const generation = await generate(
    { systemPrompt: SYSTEM_PROMPT, concept, brandName, responseSchema: RESPONSE_SCHEMA },
    settings,
    CATALOG,
    SCHEMA,
  )
  const totalMs = Date.now() - started

  // Before answering, so a valid brandbook never leaves without being charged. If it fails, the
  // brandbook still goes out, because Gemini is already paid for. The hold will expire without
  // charging the user and leave the worst case counted, which is what `reservation.quota` says for now.
  // D16: an off-topic answer is a valid answer, but only a brandbook spends an attempt. Its calls
  // still count on the global cap, because settle counts them whatever the result.
  const { result, calls } = generation
  const chargeable = result.ok && 'brandbook' in result.response
  // Signed before charging: if signing failed, the attempt would be charged with nothing delivered. Only a brandbook
  // carries a logo, so an off-topic answer has no token.
  const signed =
    result.ok && 'brandbook' in result.response
      ? {
          ...result.response,
          logo_token: await firmarLogo(result.response.brandbook.logo, signing.secret, Date.now(), signing.ttlMs),
        }
      : null
  let settlement: Settlement | null = null
  try {
    settlement = await client.settle(reservation.holdId, who, { valid: chargeable, calls: calls.length })
  } catch (error) {
    console.error('afterhours-ai: no se pudo cerrar la reserva', error)
  }
  logGeneration(generation, totalMs, settlement)
  const quota = settlement?.quota ?? reservation.quota

  if (result.ok) {
    let response: GenerateResponse
    if ('fuera_de_tema' in result.response) response = { ...result.response, ...quota }
    else if (signed !== null) response = { ...signed, ...quota }
    else throw new Error('afterhours-ai: brandbook sin logo_token')
    return json(response)
  }
  if (result.code === 'ai_invalid_output') {
    return fail('ai_invalid_output', 502, 'La IA devolvió una propuesta que no pasó la validación. Probá de nuevo.', { quota })
  }
  return fail('ai_unavailable', 503, 'La IA no está disponible en este momento. Probá de nuevo en unos minutos.', {
    upstreamStatus: result.upstreamStatus,
    quota,
  })
}

/**
 * W6, step 9. Order: clientId -> configuration -> the logo's signature (before anything is called: no siteverify, no
 * ledger, no image) -> Turnstile -> reservation on the logo ledger -> grid(s) and /procesar (src/logo.ts) -> settle.
 * Only a logo with options spends the attempt (plan_W6.md, question 7); its image calls count on the global cap
 * whatever the result.
 */
async function handleLogo(request: Request, env: Env): Promise<Response> {
  const body = await readBody<LogoBody>(request)
  if (!isClientId(body?.clientId)) return fail('invalid_params', 400, CLIENT_ID_MESSAGE)

  const settings = logoSettings(env)
  const signing = readLogoSigning(env)
  const access = readLedger(env, LOGO_LEDGER)
  const turnstileSecret = env.TURNSTILE_SECRET_KEY?.trim() || null
  const ai = env.AI ?? null
  if ('missing' in settings || 'missing' in signing || 'missing' in access || turnstileSecret === null || ai === null) {
    const missing = [
      ...(ai === null ? ['AI'] : []),
      ...('missing' in settings ? settings.missing : []),
      ...('missing' in signing ? signing.missing : []),
      ...('missing' in access ? access.missing : []),
      ...(turnstileSecret === null ? ['TURNSTILE_SECRET_KEY'] : []),
    ]
    return fail('missing_config', 500, `Faltan o no son válidas estas variables del Worker: ${missing.join(', ')}.`)
  }

  const verificacion = await verificarLogo(body.logo, body.logo_token, signing.secret, Date.now())
  if (!verificacion.ok) {
    console.error(JSON.stringify({ event: 'logo_token_invalid', reason: verificacion.motivo }))
    return fail('logo_token_invalid', 403, 'Este logo no es el que propuso la IA o ya venció. Generá la propuesta de nuevo.')
  }

  const { client } = access
  const who = await whoIsAsking(request, body.clientId, access.ipSecret)

  const captcha = await verifyTurnstile(body.turnstileToken, turnstileSecret, request.headers.get('CF-Connecting-IP'))
  if (!captcha.ok) {
    console.error(JSON.stringify({ event: 'captcha_failed', reason: captcha.reason }))
    return fail('captcha_failed', 403, 'No pudimos verificar que sos una persona. Probá de nuevo.', {
      quota: await quotaIfAvailable(client, who),
    })
  }

  // If the ledger fails this throws, on purpose: without it, no image is asked for.
  const reservation = await client.reserve(who)
  if (!reservation.ok) {
    return reservation.code === 'global_limit'
      ? fail('global_limit', 429, 'Los logos llegaron a su límite de hoy. El resto de la app sigue funcionando.', { quota: reservation.quota })
      : fail('quota_exceeded', 429, 'Ya usaste tu logo de hoy. El resto de la app sigue funcionando.', { quota: reservation.quota })
  }

  const started = Date.now()
  const resultado = await generarLogo(verificacion.logo, settings, started + settings.budgetMs, {
    ai,
    fetch: (input, init) => fetch(input, init),
  })
  const totalMs = Date.now() - started

  // Before answering, as in /generate: options never leave without being charged. If settling fails they still go out.
  let settlement: Settlement | null = null
  try {
    settlement = await client.settle(reservation.holdId, who, { valid: resultado.kind === 'ok', calls: resultado.llamadasImagen })
  } catch (error) {
    console.error('afterhours-ai: no se pudo cerrar la reserva del logo', error)
  }
  logLogo(resultado, totalMs, settlement)
  const quota = settlement?.quota ?? reservation.quota

  switch (resultado.kind) {
    case 'ok': {
      const response: LogoResponse = { opciones: resultado.opciones, backend: resultado.backend, grillas: resultado.grillas, ...quota }
      return json(response)
    }
    case 'sin_opciones':
      return fail('ai_invalid_output', 502, 'La IA no dio ningún símbolo usable. No se descontó el intento: probá de nuevo.', { quota })
    case 'no_disponible':
      return fail('ai_unavailable', 503, 'La IA de imágenes no está disponible en este momento. Probá de nuevo en unos minutos.', { quota })
    case 'error_pedido':
      return fail('ai_unavailable', 500, 'Algo falló dentro del Worker.', { quota })
  }
}

const isPairId = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && PAIR_IDS.has(value)

/**
 * W6, step 12c. The same order as /logo: clientId -> pairs -> configuration -> the logo's signature (before anything is called)
 * -> Turnstile -> reservation on the `nombre` ledger -> the 3 calls to /nombre (src/logo-nombre.ts) -> settle. The texts come
 * from the signed logo: whatever else the body carries is ignored (as /logo does). Only a request whose 3 answers are good
 * spends the attempt; its calls count on the global cap whatever the result.
 */
async function handleLogoNombre(request: Request, env: Env): Promise<Response> {
  const body = await readBody<LogoNombreBody>(request)
  if (!isClientId(body?.clientId)) return fail('invalid_params', 400, CLIENT_ID_MESSAGE)
  if (!isPairId(body.par_titular) || !isPairId(body.par_texto)) {
    return fail('invalid_params', 400, 'Los campos «par_titular» y «par_texto» tienen que ser ids de pares tipográficos del catálogo.')
  }

  const settings = nombreSettings(env)
  const signing = readLogoSigning(env)
  const access = readLedger(env, NOMBRE_LEDGER)
  const turnstileSecret = env.TURNSTILE_SECRET_KEY?.trim() || null
  let plan: ReturnType<typeof planDeTextos> | null = null
  try {
    plan = planDeTextos(PLANTILLAS.textos)
  } catch (error) {
    console.error('afterhours-ai: textos de logo_plantillas.json no válidos', error)
  }
  if ('missing' in settings || 'missing' in signing || 'missing' in access || turnstileSecret === null || plan === null) {
    const missing = [
      ...('missing' in settings ? settings.missing : []),
      ...('missing' in signing ? signing.missing : []),
      ...('missing' in access ? access.missing : []),
      ...(turnstileSecret === null ? ['TURNSTILE_SECRET_KEY'] : []),
      ...(plan === null ? ['textos de logo_plantillas.json'] : []),
    ]
    return fail('missing_config', 500, `Faltan o no son válidas estas variables del Worker: ${missing.join(', ')}.`)
  }

  const verificacion = await verificarLogo(body.logo, body.logo_token, signing.secret, Date.now())
  if (!verificacion.ok) {
    console.error(JSON.stringify({ event: 'logo_token_invalid', reason: verificacion.motivo }))
    return fail('logo_token_invalid', 403, 'Este logo no es el que propuso la IA o ya venció. Generá la propuesta de nuevo.')
  }

  const { client } = access
  const who = await whoIsAsking(request, body.clientId, access.ipSecret)

  const captcha = await verifyTurnstile(body.turnstileToken, turnstileSecret, request.headers.get('CF-Connecting-IP'))
  if (!captcha.ok) {
    console.error(JSON.stringify({ event: 'captcha_failed', reason: captcha.reason }))
    return fail('captcha_failed', 403, 'No pudimos verificar que sos una persona. Probá de nuevo.', {
      quota: await quotaIfAvailable(client, who),
    })
  }

  // If the ledger fails this throws, on purpose: without it, Modal is not called.
  const reservation = await client.reserve(who)
  if (!reservation.ok) {
    return reservation.code === 'global_limit'
      ? fail('global_limit', 429, 'Los logos completos llegaron a su límite de hoy. El resto de la app sigue funcionando.', { quota: reservation.quota })
      : fail('quota_exceeded', 429, 'Ya armaste tus logos completos por ahora. El resto de la app sigue funcionando.', { quota: reservation.quota })
  }

  const started = Date.now()
  const pedidos = armarPedidos(plan, verificacion.logo, { titular: body.par_titular, texto: body.par_texto })
  const resultado = await pedirNombres(pedidos, settings, started + settings.budgetMs, (input, init) => fetch(input, init))
  const totalMs = Date.now() - started

  let settlement: Settlement | null = null
  try {
    settlement = await client.settle(reservation.holdId, who, { valid: resultado.kind === 'ok', calls: resultado.llamadas.length })
  } catch (error) {
    console.error('afterhours-ai: no se pudo cerrar la reserva del logo completo', error)
  }
  logNombre(resultado, totalMs, settlement)
  const quota = settlement?.quota ?? reservation.quota

  switch (resultado.kind) {
    case 'ok': {
      const response: LogoNombreResponse = {
        nombre: resultado.nombre,
        tagline: resultado.tagline,
        sello_nombre: resultado.sello_nombre,
        sello: resultado.sello,
        ...quota,
      }
      return json(response)
    }
    case 'glifo_faltante':
      return fail('ai_invalid_output', 502, 'La tipografía no tiene un carácter del nombre, el tagline o el sello. No se descontó el intento: probá de nuevo.', { quota })
    case 'no_disponible':
      return fail('ai_unavailable', 503, 'Los contornos del nombre no están disponibles en este momento. Probá de nuevo en unos minutos.', { quota })
    case 'error_pedido':
      return fail('ai_unavailable', 500, 'Algo falló dentro del Worker.', { quota })
  }
}

async function handleQuota(request: Request, url: URL, env: Env): Promise<Response> {
  const clientId = url.searchParams.get('clientId')
  if (!isClientId(clientId)) return fail('invalid_params', 400, CLIENT_ID_MESSAGE)

  const access = readLimits(env)
  if ('missing' in access) {
    return fail('missing_config', 500, `Faltan o no son válidas estas variables del Worker: ${access.missing.join(', ')}.`)
  }
  const quota: QuotaInfo = await access.client.peek(await whoIsAsking(request, clientId, access.ipSecret))
  return json(quota)
}

// ─── Entry point ────────────────────────────────────────────────────────────

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    const origin = request.headers.get('Origin')
    const allowed = origin !== null && allowedOrigins(env).includes(origin)

    // `/` stays open to anyone as a status check; it never touches Gemini.
    if (url.pathname === '/' && request.method === 'GET') {
      const status = json({
        service: 'afterhours-ai',
        ok: true,
        keyConfigured: Boolean(env.GEMINI_API_KEY?.trim()),
        endpoints: ['/generate', '/quota', '/logo', '/logo-nombre'],
      })
      return withCors(status, allowed ? origin : null)
    }

    // Requests without Origin (a browser tab, curl, scripts) are refused too: the Worker URL
    // is public in the site's JavaScript and every generation costs money.
    if (!allowed) {
      return fail(
        'origin_not_allowed',
        403,
        origin === null
          ? 'Este servicio solo responde a la web de AFTERHOURS (el pedido no trae la cabecera Origin).'
          : `El origen ${origin} no tiene permiso para usar este servicio.`,
      )
    }

    if (request.method === 'OPTIONS') {
      return withCors(
        new Response(null, {
          status: 204,
          headers: {
            'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type',
            'Access-Control-Max-Age': '86400',
          },
        }),
        origin,
      )
    }

    let response: Response
    try {
      if (url.pathname === '/generate') {
        response = request.method === 'POST' ? await handleGenerate(request, env) : fail('method_not_allowed', 405, 'Solo se aceptan pedidos POST.')
      } else if (url.pathname === '/quota') {
        response = request.method === 'GET' ? await handleQuota(request, url, env) : fail('method_not_allowed', 405, 'Solo se aceptan pedidos GET.')
      } else if (url.pathname === '/logo') {
        response = request.method === 'POST' ? await handleLogo(request, env) : fail('method_not_allowed', 405, 'Solo se aceptan pedidos POST.')
      } else if (url.pathname === '/logo-nombre') {
        response = request.method === 'POST' ? await handleLogoNombre(request, env) : fail('method_not_allowed', 405, 'Solo se aceptan pedidos POST.')
      } else {
        response = fail('not_found', 404, 'Esta dirección no existe. Usá /generate, /logo, /logo-nombre o /quota.')
      }
    } catch (error) {
      console.error('afterhours-ai: error inesperado', error)
      response = fail('ai_unavailable', 500, 'Algo falló dentro del Worker.')
    }
    return withCors(response, origin)
  },
} satisfies ExportedHandler<Env>
