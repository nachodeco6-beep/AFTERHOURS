/**
 * The image of the logo symbol (W6, step 8): the 2x2 grid from FLUX.1 schnell. Workers AI first (binding `AI`, free daily
 * allocation, no cold start). When Workers AI fails, straight to Modal (`POST /generar` of modal-logo/app.py) with no
 * retry to Workers AI (D28.6). Only a malformed request of ours stays as our error and does not go to Modal (Santino,
 * 27/11). The image is not decoded here: the base64 goes on as is (plan_W6.md, section 2).
 *
 * Workers AI error codes: the official table (developers.cloudflare.com/workers-ai/platform/errors, 06/11/2026) and what
 * L0 got for real (8007 NSFW and 5006 bad input, in resultados_errores/l0/generar/). 4006 is not in the table: it is what
 * the Cloudflare forum reports, with a 429, for the used-up daily allocation. How the binding throws its errors is not
 * documented: workerd builds the message as "<code>: <message>" and (today) sets no numeric `err.code`, so the code is read
 * from `err.code` when it is an integer of 1000 to 9999, or from the first "NNNN:" of the message before the "(uuid)".
 * The message is read from any object with a text `message`, not only from an `Error`. That is an ASSUMPTION, checked in
 * step 12b with real calls.
 *
 * When the wait for Workers AI ends (LOGO_WAI_TIMEOUT_MS or the deadline) the binding gets an abort through `AiOptions.signal`
 * and the race stays as a backup. Whether the inference is cancelled, or not billed, is not documented: assume it may be billed.
 */
import { buildLogoPrompt, type LogoPromptInput } from './logo-prompt.ts'

/** The steps of L0 (schnell). Workers AI does not take a seed: in L0 a `seed` gave 5006. */
export const WAI_STEPS = 4

export interface LogoImageEnv {
  AI?: Ai
  /** Workers AI model for `detail: simple` (D9). Both point to schnell until L1 closes. */
  LOGO_MODELO_SIMPLE?: string
  LOGO_MODELO_DETALLADO?: string
  /** How long Workers AI gets before going to Modal (PROVISIONAL, 10000). */
  LOGO_WAI_TIMEOUT_MS?: string
  /** URL of FluxSchnell.generar (modal serve or deploy). Not a secret, but it never reaches the frontend. */
  MODAL_GENERAR_URL?: string
  /** Proxy auth of Modal: they go only in the Modal-Key and Modal-Secret headers. */
  MODAL_KEY?: string
  MODAL_SECRET?: string
}

export interface LogoImageSettings {
  modeloSimple: string
  modeloDetallado: string
  waiTimeoutMs: number
  modalUrl: string
  modalKey: string
  modalSecret: string
}

const nonEmpty = (raw: string | undefined): string | null => (typeof raw === 'string' && raw.trim() ? raw.trim() : null)

/** setTimeout takes at most 2^31 - 1 ms: above that it fires at once. */
const MAX_TIMER_MS = 2147483647

export function positiveInt(raw: string | undefined): number | null {
  if (typeof raw !== 'string' || !/^[1-9]\d*$/.test(raw.trim())) return null
  const value = Number(raw.trim())
  return value <= MAX_TIMER_MS ? value : null
}

/** Milliseconds left to the deadline, or null when there are none or the deadline is not a finite number. */
function restanteMs(deadline: number): number | null {
  const restante = deadline - Date.now()
  return Number.isFinite(restante) && restante > 0 ? restante : null
}

const isInt = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value)

/** Only a plain https URL: no query, no fragment and no user or password, so nothing secret can ride in it. */
export function modalUrl(raw: string | undefined): string | null {
  const text = nonEmpty(raw)
  if (text === null || text.includes('?') || text.includes('#')) return null
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') return null
  return text
}

function readImageSettings(env: LogoImageEnv) {
  return {
    modeloSimple: nonEmpty(env.LOGO_MODELO_SIMPLE),
    modeloDetallado: nonEmpty(env.LOGO_MODELO_DETALLADO),
    waiTimeoutMs: positiveInt(env.LOGO_WAI_TIMEOUT_MS),
    modalUrl: modalUrl(env.MODAL_GENERAR_URL),
    modalKey: nonEmpty(env.MODAL_KEY),
    modalSecret: nonEmpty(env.MODAL_SECRET),
  }
}

const VARIABLE_DE: Readonly<Record<keyof LogoImageSettings, string>> = {
  modeloSimple: 'LOGO_MODELO_SIMPLE',
  modeloDetallado: 'LOGO_MODELO_DETALLADO',
  waiTimeoutMs: 'LOGO_WAI_TIMEOUT_MS',
  modalUrl: 'MODAL_GENERAR_URL',
  modalKey: 'MODAL_KEY',
  modalSecret: 'MODAL_SECRET',
}

/** The settings, or null when one is missing or wrong (the /logo endpoint answers that as its own error). */
export function logoImageSettings(env: LogoImageEnv): LogoImageSettings | null {
  const settings = readImageSettings(env)
  return Object.values(settings).some((value) => value === null) ? null : (settings as LogoImageSettings)
}

/** The names of the variables that are missing or wrong, for the missing_config message of /logo. */
export function logoImageMissing(env: LogoImageEnv): string[] {
  return Object.entries(readImageSettings(env))
    .filter(([, value]) => value === null)
    .map(([key]) => VARIABLE_DE[key as keyof LogoImageSettings])
}

/** Why the image went to Modal. */
export type MotivoModal = 'nsfw' | 'cupo' | 'capacidad' | 'timeout' | 'wai_config' | 'servidor' | 'sin_imagen'

const A_MODAL: Readonly<Record<number, MotivoModal>> = {
  8007: 'nsfw',
  3036: 'cupo', // 429, documented: daily free allocation used up
  4006: 'cupo', // 429, reported in the forum for the same thing
  3040: 'capacidad', // 429, capacity temporarily exceeded
  3007: 'timeout', // 408
  3008: 'timeout', // 408, aborted
  3023: 'wai_config', // 403, account blocked
  5035: 'wai_config', // 403, model needs Workers Paid
  5016: 'wai_config', // 403, model terms not accepted
  5018: 'wai_config', // 403, account not allowed for the model
  3041: 'wai_config', // 403, account not allowed for the model
  5028: 'wai_config', // 410, model deprecated
}

/** A malformed request of ours: Modal would not fix it. */
const PEDIDO_MAL_ARMADO: ReadonlySet<number> = new Set([5004, 5006, 5007, 3003, 3006, 3042])

/** The Workers AI code of a thrown error, or null. */
export function codigoErrorWai(err: unknown): number | null {
  if (typeof err === 'object' && err !== null) {
    // Only a Workers AI code (4 digits). Another number (an HTTP status, 0, -1) says nothing: the message is read.
    const code = (err as { code?: unknown }).code
    if (isInt(code) && code >= 1000 && code <= 9999) return code
  }
  let message = ''
  if (typeof err === 'string') message = err
  else if (typeof err === 'object' && err !== null) {
    const text = (err as { message?: unknown }).message
    if (typeof text === 'string') message = text
  }
  // The "(uuid)" at the end can hold 4 digits followed by nothing like a code; it never counts.
  const match = /(?:^|\D)(\d{4}):/.exec(message.split('(')[0])
  return match ? Number(match[1]) : null
}

export interface ClasificacionWai {
  codigo: number | null
  motivo: MotivoModal | 'wai_pedido'
  aModal: boolean
}

export function clasificarErrorWai(err: unknown): ClasificacionWai {
  const codigo = codigoErrorWai(err)
  if (codigo !== null && PEDIDO_MAL_ARMADO.has(codigo)) return { codigo, motivo: 'wai_pedido', aModal: false }
  const motivo = (codigo !== null && Object.hasOwn(A_MODAL, codigo) ? A_MODAL[codigo] : null) ?? 'servidor'
  return { codigo, motivo, aModal: true }
}

/** One call, for the log. Never the prompt, the URL or a key. */
export type LlamadaImagen =
  | { backend: 'workers-ai'; modelo: string; resultado: 'ok' | MotivoModal | 'wai_pedido'; codigo: number | null; ms: number }
  | {
      backend: 'modal'
      resultado: 'ok' | 'error_pedido' | 'http' | 'timeout' | 'red' | 'respuesta'
      status: number | null
      codigo: string | null
      ms: number
    }

export type ImagenLogoResult =
  | { kind: 'ok'; backend: 'workers-ai'; imagen: string; modelo: string; llamadas: LlamadaImagen[] }
  | {
      kind: 'ok'
      backend: 'modal'
      imagen: string
      motivo: MotivoModal
      seed: number
      clip_tokens: number
      t5_tokens: number
      llamadas: LlamadaImagen[]
    }
  | { kind: 'error_pedido'; backend: 'workers-ai' | 'modal'; codigo: number | string | null; llamadas: LlamadaImagen[] }
  | { kind: 'no_disponible'; motivo: MotivoModal; llamadas: LlamadaImagen[] }

export interface ImagenLogoDeps {
  ai: Pick<Ai, 'run'>
  fetch: typeof fetch
}

class TimeoutWai extends Error {}

/**
 * Runs `start` with a signal that is aborted when `ms` pass. The timeout rejects first and aborts after, so the race is
 * always won by the timeout and not by the rejection that the abort causes. The abort never happens on success or on an error.
 */
async function conTimeout<T>(start: (signal: AbortSignal) => Promise<T>, ms: number): Promise<T> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | null = null
  const limite = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new TimeoutWai())
      controller.abort()
    }, ms)
  })
  try {
    return await Promise.race([start(controller.signal), limite])
  } finally {
    clearTimeout(timer)
  }
}

/** The text of a 400 from Modal that may go to the log: a stable code (lowercase, `_` and `:`), else 'otro'. */
const CODIGO_MODAL_400 = /^[a-z0-9_:]{1,64}$/

/** `error` of a 400 of /generar or /procesar: modal-logo/afterhours_logo/pedidos.py gives stable codes; anything else is not logged. */
export function codigoModal400(data: Record<string, unknown> | null): string | null {
  const error = data?.error
  if (typeof error !== 'string') return null
  return CODIGO_MODAL_400.test(error) ? error : 'otro'
}

/**
 * One POST to an endpoint of modal-logo/app.py (also /procesar, src/logo.ts). The proxy auth keys go only in the headers.
 * The body is read inside the timeout too: headers can arrive and the body hang.
 */
export async function postModal(
  fetchFn: typeof fetch,
  url: string,
  settings: Pick<LogoImageSettings, 'modalKey' | 'modalSecret'>,
  body: Record<string, string | number>,
  signal: AbortSignal,
): Promise<{ status: number; raw: string }> {
  const aborted = new Promise<never>((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason as Error), { once: true })
  })
  const work = (async () => {
    const res = await fetchFn(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Modal-Key': settings.modalKey, 'Modal-Secret': settings.modalSecret },
      body: JSON.stringify(body),
      signal,
    })
    // The callers only read the body of a 200 and of a 400: any other answer is not read (it may hang or be large).
    if (res.status !== 200 && res.status !== 400) {
      await res.body?.cancel()
      return { status: res.status, raw: '' }
    }
    return { status: res.status, raw: await res.text() }
  })()
  return Promise.race([work, aborted])
}

export function parseJson(raw: string): Record<string, unknown> | null {
  try {
    const data: unknown = JSON.parse(raw)
    return typeof data === 'object' && data !== null && !Array.isArray(data) ? (data as Record<string, unknown>) : null
  } catch {
    return null
  }
}

async function generarEnModal(
  prompt: string,
  motivo: MotivoModal,
  settings: LogoImageSettings,
  deadline: number,
  fetchFn: typeof fetch,
  llamadas: LlamadaImagen[],
): Promise<ImagenLogoResult> {
  const restante = restanteMs(deadline)
  if (restante === null) return { kind: 'no_disponible', motivo, llamadas }

  const signal = AbortSignal.timeout(restante)
  const started = Date.now()
  let respuesta: { status: number; raw: string }
  try {
    respuesta = await postModal(fetchFn, settings.modalUrl, settings, { prompt }, signal)
  } catch {
    const resultado = signal.aborted ? 'timeout' : 'red'
    llamadas.push({ backend: 'modal', resultado, status: null, codigo: null, ms: Date.now() - started })
    return { kind: 'no_disponible', motivo, llamadas }
  }
  const ms = Date.now() - started
  const { status, raw } = respuesta
  const data = parseJson(raw)

  if (status === 400) {
    // modal-logo/afterhours_logo/pedidos.py: {"error": <stable code>, "detalle"}. The detail stays out of the log.
    const codigo = codigoModal400(data)
    llamadas.push({ backend: 'modal', resultado: 'error_pedido', status, codigo, ms })
    return { kind: 'error_pedido', backend: 'modal', codigo, llamadas }
  }
  if (status !== 200) {
    llamadas.push({ backend: 'modal', resultado: 'http', status, codigo: null, ms })
    return { kind: 'no_disponible', motivo, llamadas }
  }
  const imagen = data?.imagen
  if (typeof imagen !== 'string' || !imagen.trim() || !isInt(data?.seed) || !isInt(data?.clip_tokens) || !isInt(data?.t5_tokens)) {
    llamadas.push({ backend: 'modal', resultado: 'respuesta', status, codigo: null, ms })
    return { kind: 'no_disponible', motivo, llamadas }
  }
  llamadas.push({ backend: 'modal', resultado: 'ok', status, codigo: null, ms })
  return {
    kind: 'ok',
    backend: 'modal',
    imagen,
    motivo,
    seed: data.seed as number,
    clip_tokens: data.clip_tokens as number,
    t5_tokens: data.t5_tokens as number,
    llamadas,
  }
}

/** The Workers AI model for this logo (D9): by `detail`. */
export const modeloWai = (logo: Pick<LogoPromptInput, 'detail'>, settings: LogoImageSettings): string =>
  logo.detail === 'detailed' ? settings.modeloDetallado : settings.modeloSimple

/**
 * Where the second grid of step 9 may go (D28.4, "same backend" = same model; Santino, 27/11):
 *   directoAModal  the first grid came from Modal: Workers AI already failed in this logo and is not asked again
 *   sinModal       Workers AI only: Modal runs another model than the first grid did
 * Without it, the first grid's route: Workers AI and, if it fails, Modal.
 */
export type RutaImagen = { directoAModal: MotivoModal } | { sinModal: true }

/**
 * One grid. At most 1 call to Workers AI and 1 to Modal; the second grid of D28.4 is step 9's (src/logo.ts).
 * `deadline` is an epoch in ms (the /logo budget); Modal gets whatever is left of it.
 */
export async function generarImagenLogo(
  logo: LogoPromptInput,
  settings: LogoImageSettings,
  deadline: number,
  deps: ImagenLogoDeps,
  ruta?: RutaImagen,
): Promise<ImagenLogoResult> {
  const { prompt } = buildLogoPrompt(logo)
  const modelo = modeloWai(logo, settings)
  const llamadas: LlamadaImagen[] = []

  const restante = restanteMs(deadline)
  if (restante === null) return { kind: 'no_disponible', motivo: 'timeout', llamadas }
  if (ruta && 'directoAModal' in ruta) return generarEnModal(prompt, ruta.directoAModal, settings, deadline, deps.fetch, llamadas)

  const started = Date.now()
  let motivo: MotivoModal
  try {
    const salida: unknown = await conTimeout(
      (signal) => deps.ai.run(modelo, { prompt, steps: WAI_STEPS }, { signal }),
      Math.min(settings.waiTimeoutMs, restante),
    )
    const imagen = (salida as { image?: unknown } | null)?.image
    if (typeof imagen === 'string' && imagen.trim()) {
      llamadas.push({ backend: 'workers-ai', modelo, resultado: 'ok', codigo: null, ms: Date.now() - started })
      return { kind: 'ok', backend: 'workers-ai', imagen, modelo, llamadas }
    }
    motivo = 'sin_imagen'
    llamadas.push({ backend: 'workers-ai', modelo, resultado: motivo, codigo: null, ms: Date.now() - started })
  } catch (err) {
    const ms = Date.now() - started
    if (err instanceof TimeoutWai) {
      motivo = 'timeout'
      llamadas.push({ backend: 'workers-ai', modelo, resultado: motivo, codigo: null, ms })
    } else {
      const clasificacion = clasificarErrorWai(err)
      llamadas.push({ backend: 'workers-ai', modelo, resultado: clasificacion.motivo, codigo: clasificacion.codigo, ms })
      if (!clasificacion.aModal) return { kind: 'error_pedido', backend: 'workers-ai', codigo: clasificacion.codigo, llamadas }
      motivo = clasificacion.motivo as MotivoModal
    }
  }
  if (ruta && 'sinModal' in ruta) return { kind: 'no_disponible', motivo, llamadas }
  return generarEnModal(prompt, motivo, settings, deadline, deps.fetch, llamadas)
}
