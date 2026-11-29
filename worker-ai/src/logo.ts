/**
 * One logo (W6, step 9): grid -> POST /procesar of modal-logo/app.py -> if fewer than LOGO_MIN_OPCIONES (3, PROVISIONAL)
 * deliverable options are left after dropping the repeated and the rejected ones, a second grid (D28.4) -> /procesar ->
 * the second grid's options at <= 5 bits of dHash from one of the first are dropped -> up to 4 options.
 *
 * Second grid, "same backend" means same model (Santino, 27/11):
 *   - first grid from Modal: Workers AI already failed in this logo; the second goes straight to Modal (D28.6, no retry)
 *   - first grid from Workers AI: Workers AI again and, if it fails, Modal only if Modal runs the same model
 *     (LOGO_MODELO_MODAL); if not, the first grid's options are delivered.
 * So the worst case is 3 image calls: Workers AI ok + Workers AI fails + Modal, or Workers AI fails + Modal + Modal.
 * That is what a reservation sets aside on the global image cap.
 *
 * The images and the SVGs are not decoded here: the base64 goes to /procesar as is (plan_W6.md, section 2).
 */
import type { Logo, LogoOption, LogoTexture } from '../../shared/types.ts'
import {
  codigoModal400,
  generarImagenLogo,
  logoImageMissing,
  logoImageSettings,
  modalUrl,
  parseJson,
  positiveInt,
  postModal,
  type ImagenLogoDeps,
  type LlamadaImagen,
  type LogoImageEnv,
  type LogoImageSettings,
  type RutaImagen,
} from './logo-image.ts'

/** D28.4: at most 2 grids per logo. */
export const LOGO_MAX_GRILLAS = 2
/** The most image calls one logo can make (see above): what a reservation sets aside on LOGO_GLOBAL_PER_DAY. */
export const LOGO_MAX_LLAMADAS_IMAGEN = 3
export const LOGO_MAX_OPCIONES = 4
/** What a reservation of the logo ledger has to outlast LOGO_TIMEOUT_BUDGET_MS by, so it does not expire while a logo is still running. */
export const LOGO_HOLD_MARGIN_MS = 10000
/** D28.5, the same as UMBRAL_REPETIDA of modal-logo/afterhours_logo/procesar.py: at this distance or less, the same option. */
export const UMBRAL_REPETIDA = 5

/** Model ids of each backend -> the model they run. An id that is not here counts as another model. */
const MODELO_CANONICO: Readonly<Record<string, string>> = {
  '@cf/black-forest-labs/flux-1-schnell': 'flux.1-schnell', // Workers AI
  'black-forest-labs/FLUX.1-schnell': 'flux.1-schnell', // MODEL_ID of modal-logo/app.py
}

export function mismoModelo(a: string, b: string): boolean {
  if (!Object.hasOwn(MODELO_CANONICO, a) || !Object.hasOwn(MODELO_CANONICO, b)) return false
  return MODELO_CANONICO[a] === MODELO_CANONICO[b]
}

/** Hamming distance between two 64-bit dHashes in 16 hex digits. */
export function hamming(a: string, b: string): number {
  let x = BigInt(`0x${a}`) ^ BigInt(`0x${b}`)
  let bits = 0
  while (x) {
    bits += Number(x & 1n)
    x >>= 1n
  }
  return bits
}

// ─── Settings ───────────────────────────────────────────────────────────────

export interface LogoEnv extends LogoImageEnv {
  /** URL of `procesar` of modal-logo/app.py (modal serve or deploy). Same rule as MODAL_GENERAR_URL */
  MODAL_PROCESAR_URL?: string
  /** Fewer deliverable options than this after the first grid: second grid (D28.4). 1 to 4; PROVISIONAL 3 */
  LOGO_MIN_OPCIONES?: string
  /** A second grid is only asked for with at least this many ms left of the budget (15000, PROVISIONAL: measure it in step 12b) */
  LOGO_MIN_SEGUNDA_MS?: string
  /** The whole /logo request, both grids and both /procesar included (90000) */
  LOGO_TIMEOUT_BUDGET_MS?: string
  /** The model FluxSchnell.generar runs (MODEL_ID of modal-logo/app.py) */
  LOGO_MODELO_MODAL?: string
}

export interface LogoSettings {
  imagen: LogoImageSettings
  procesarUrl: string
  minOpciones: number
  minSegundaMs: number
  budgetMs: number
  modeloModal: string
}

/** The settings, or the names of the variables that are missing or wrong (D9: no defaults). */
export function logoSettings(env: LogoEnv): LogoSettings | { missing: string[] } {
  const imagen = logoImageSettings(env)
  const procesarUrl = modalUrl(env.MODAL_PROCESAR_URL)
  const rawMin = positiveInt(env.LOGO_MIN_OPCIONES)
  const minOpciones = rawMin !== null && rawMin <= LOGO_MAX_OPCIONES ? rawMin : null
  const minSegundaMs = positiveInt(env.LOGO_MIN_SEGUNDA_MS)
  const budgetMs = positiveInt(env.LOGO_TIMEOUT_BUDGET_MS)
  const modeloModal = env.LOGO_MODELO_MODAL?.trim() || null
  if (imagen === null || procesarUrl === null || minOpciones === null || minSegundaMs === null || budgetMs === null || modeloModal === null) {
    const checks: [string, unknown][] = [
      ['MODAL_PROCESAR_URL', procesarUrl],
      ['LOGO_MIN_OPCIONES', minOpciones],
      ['LOGO_MIN_SEGUNDA_MS', minSegundaMs],
      ['LOGO_TIMEOUT_BUDGET_MS', budgetMs],
      ['LOGO_MODELO_MODAL', modeloModal],
    ]
    return { missing: [...logoImageMissing(env), ...checks.filter(([, value]) => value === null).map(([name]) => name)] }
  }
  return { imagen, procesarUrl, minOpciones, minSegundaMs, budgetMs, modeloModal }
}

// ─── /procesar ──────────────────────────────────────────────────────────────

/** One call to /procesar, for the log: never the image, the URL, a key or an SVG. */
export interface LlamadaProcesar {
  backend: 'procesar'
  resultado: 'ok' | 'error_pedido' | 'http' | 'timeout' | 'red' | 'respuesta'
  status: number | null
  codigo: string | null
  entregables: number | null
  ms: number
}

export type LlamadaLogo = (LlamadaImagen | LlamadaProcesar) & { grilla: 1 | 2 }

type Entregable = Omit<LogoOption, 'grilla'>

type Procesada =
  | { kind: 'ok'; entregables: Entregable[] }
  | { kind: 'error_pedido' }
  | { kind: 'no_disponible' }

const CASOS: ReadonlySet<string> = new Set(['cuadrado', 'ancho', 'alto'])
const TEXTURAS: ReadonlySet<string> = new Set(['clean', 'rough'])
const DHASH_RE = /^[0-9a-f]{16}$/
const isInt = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value)
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function chica(value: unknown): { svg: string; llega: boolean } | null {
  if (!isObject(value) || typeof value.svg !== 'string' || !value.svg || typeof value.llega !== 'boolean') return null
  return { svg: value.svg, llega: value.llega }
}

/** A deliverable option of servicio.opcion_publica, or null if any field is not what /procesar promises. */
function entregable(value: unknown): Entregable | null {
  if (!isObject(value)) return null
  const { q, dhash, caso, textura, nodos, svg } = value
  if (!isInt(q) || q < 1 || q > 4) return null
  if (typeof dhash !== 'string' || !DHASH_RE.test(dhash)) return null
  if (typeof caso !== 'string' || !CASOS.has(caso)) return null
  if (typeof textura !== 'string' || !TEXTURAS.has(textura)) return null
  if (!isInt(nodos) || nodos < 1 || typeof svg !== 'string' || !svg) return null
  if (!isObject(value.chica)) return null
  const chica16 = chica(value.chica['16'])
  const chica32 = chica(value.chica['32'])
  if (chica16 === null || chica32 === null) return null
  return { q, dhash, caso: caso as Entregable['caso'], textura: textura as LogoTexture, nodos, svg, chica: { '16': chica16, '32': chica32 } }
}

/** The deliverable options in q order, or null if the answer is not what servicio.procesar promises. */
function leerProcesar(data: Record<string, unknown> | null): Entregable[] | null {
  if (!data || !Array.isArray(data.opciones)) return null
  const salida: Entregable[] = []
  for (const opcion of data.opciones) {
    if (!isObject(opcion)) return null
    // servicio.opcion_publica: `descarte` is null (deliverable) or the reason, a non-empty text. Anything else (missing, false, a
    // number, an object, an empty text) is an answer that is not what /procesar promises, not an option to skip.
    if (typeof opcion.descarte === 'string' && opcion.descarte.length > 0) continue
    if (opcion.descarte !== null) return null
    const leida = entregable(opcion)
    if (leida === null) return null
    salida.push(leida)
  }
  return salida.sort((a, b) => a.q - b.q)
}

async function procesar(
  imagen: string,
  logo: Pick<Logo, 'detail' | 'texture'>,
  settings: LogoSettings,
  deadline: number,
  fetchFn: typeof fetch,
  registrar: (llamada: LlamadaProcesar) => void,
): Promise<Procesada> {
  const restante = deadline - Date.now()
  if (restante <= 0) return { kind: 'no_disponible' }
  const signal = AbortSignal.timeout(restante)
  const started = Date.now()
  const nota = (resultado: LlamadaProcesar['resultado'], status: number | null, codigo: string | null, entregables: number | null) =>
    registrar({ backend: 'procesar', resultado, status, codigo, entregables, ms: Date.now() - started })

  let respuesta: { status: number; raw: string }
  try {
    // Exactly CAMPOS_PROCESAR of modal-logo/afterhours_logo/servicio.py.
    respuesta = await postModal(fetchFn, settings.procesarUrl, settings.imagen, { imagen, detail: logo.detail, texture: logo.texture }, signal)
  } catch {
    nota(signal.aborted ? 'timeout' : 'red', null, null, null)
    return { kind: 'no_disponible' }
  }
  const data = parseJson(respuesta.raw)
  if (respuesta.status === 400) {
    // {"error": <stable code>, "detalle"}: the detail stays out of the log.
    nota('error_pedido', 400, codigoModal400(data), null)
    return { kind: 'error_pedido' }
  }
  if (respuesta.status !== 200) {
    nota('http', respuesta.status, null, null)
    return { kind: 'no_disponible' }
  }
  const entregables = leerProcesar(data)
  if (entregables === null) {
    nota('respuesta', 200, null, null)
    return { kind: 'no_disponible' }
  }
  nota('ok', 200, null, entregables.length)
  return { kind: 'ok', entregables }
}

// ─── One logo ───────────────────────────────────────────────────────────────

interface Traza {
  /** Calls to an image backend (Workers AI or Modal /generar), failed ones too: what LOGO_GLOBAL_PER_DAY counts */
  llamadasImagen: number
  llamadas: LlamadaLogo[]
}

export type LogoResult = Traza &
  (
    | { kind: 'ok'; opciones: LogoOption[]; backend: 'workers-ai' | 'modal'; grillas: 1 | 2 }
    /** Every option of every grid was dropped: no attempt is spent (plan_W6.md, question 7) */
    | { kind: 'sin_opciones'; backend: 'workers-ai' | 'modal'; grillas: 1 | 2 }
    /** The first grid: no image or /procesar unavailable */
    | { kind: 'no_disponible' }
    /** A malformed request of ours (Workers AI wai_pedido, or a 400 of Modal): a bug, not the user's */
    | { kind: 'error_pedido' }
  )

export async function generarLogo(logo: Logo, settings: LogoSettings, deadline: number, deps: ImagenLogoDeps): Promise<LogoResult> {
  const traza: Traza = { llamadasImagen: 0, llamadas: [] }
  const anotar = (grilla: 1 | 2, llamadas: (LlamadaImagen | LlamadaProcesar)[]) => {
    for (const llamada of llamadas) {
      traza.llamadas.push({ ...llamada, grilla })
      if (llamada.backend !== 'procesar') traza.llamadasImagen++
    }
  }

  const g1 = await generarImagenLogo(logo, settings.imagen, deadline, deps)
  anotar(1, g1.llamadas)
  if (g1.kind === 'error_pedido') return { kind: 'error_pedido', ...traza }
  if (g1.kind === 'no_disponible') return { kind: 'no_disponible', ...traza }

  const p1 = await procesar(g1.imagen, logo, settings, deadline, deps.fetch, (llamada) => anotar(1, [llamada]))
  if (p1.kind !== 'ok') return { kind: p1.kind, ...traza }

  const opciones: LogoOption[] = p1.entregables.map((o) => ({ grilla: 1, ...o }))
  let grillas: 1 | 2 = 1
  // A malformed request of ours in the second grid is a bug, and it must not come out as "the AI gave nothing usable".
  let errorPedido = false
  // Not with a sliver of the budget left: a grid that is cut off before it ends still counts on the image cap (and may be billed).
  if (opciones.length < settings.minOpciones && deadline - Date.now() >= settings.minSegundaMs) {
    grillas = 2
    const ruta: RutaImagen | undefined =
      g1.backend === 'modal'
        ? { directoAModal: g1.motivo }
        : mismoModelo(g1.modelo, settings.modeloModal)
          ? undefined
          : { sinModal: true }
    const g2 = await generarImagenLogo(logo, settings.imagen, deadline, deps, ruta)
    anotar(2, g2.llamadas)
    if (g2.kind === 'error_pedido') errorPedido = true
    if (g2.kind === 'ok') {
      const p2 = await procesar(g2.imagen, logo, settings, deadline, deps.fetch, (llamada) => anotar(2, [llamada]))
      if (p2.kind === 'error_pedido') errorPedido = true
      if (p2.kind === 'ok') {
        // Only the first grid's deliverables are references; /procesar already dropped the repeated ones inside each grid.
        const referencias = opciones.map((o) => o.dhash)
        for (const o of p2.entregables) {
          if (referencias.every((ref) => hamming(o.dhash, ref) > UMBRAL_REPETIDA)) opciones.push({ grilla: 2, ...o })
        }
      }
    }
  }

  if (opciones.length === 0) {
    return errorPedido ? { kind: 'error_pedido', ...traza } : { kind: 'sin_opciones', backend: g1.backend, grillas, ...traza }
  }
  return { kind: 'ok', opciones: opciones.slice(0, LOGO_MAX_OPCIONES), backend: g1.backend, grillas, ...traza }
}
