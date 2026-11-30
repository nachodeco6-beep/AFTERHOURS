/**
 * W6, step 12c: the three outlined texts of a logo (name, tagline, seal) from /nombre of modal-logo (plan_W6.md, section 13).
 *
 * The Worker is a proxy with no AI: it takes the TEXT from the signed brief (never from the body of the request), decides for
 * each text which font, which pair and which box to ask /nombre for from `textos` of shared/ai/logo_plantillas.json, makes
 * the 3 calls together and passes on only what `armarLogo` of the web uses. Whatever Nacho decides about the tagline or the
 * seal is one line of that JSON.
 */
import type { Logo, NombreContornos, NombreGlifo, TratamientoTexto } from '../../shared/types.ts'
import { codigoModal400, modalUrl, parseJson, positiveInt, postModal } from './logo-image.ts'

// ─── Settings ───────────────────────────────────────────────────────────────

/** The 3 calls of one request: what a reservation sets aside on the global cap of the `nombre` ledger. */
export const NOMBRE_LLAMADAS = 3

/** How much longer than the budget a reservation has to last, at least (the logo one asks for 10 s). */
export const NOMBRE_HOLD_MARGIN_MS = 5000

export interface NombreEnv {
  /** URL of `nombre` of modal-logo/app.py (modal serve or deploy). Same rule as MODAL_PROCESAR_URL */
  MODAL_NOMBRE_URL?: string
  /** The 3 calls to /nombre, together (15000, PROVISIONAL: measure it in step 12b) */
  NOMBRE_TIMEOUT_BUDGET_MS?: string
  /** Valid requests per browser in the rolling window (PROVISIONAL: P2 is open) */
  NOMBRE_PER_24H?: string
  NOMBRE_IP_PER_DAY?: string
  /** /nombre CALLS per UTC day, failed ones too. At least NOMBRE_LLAMADAS */
  NOMBRE_GLOBAL_PER_DAY?: string
  /** How long a reservation lasts if nobody settles it. At least NOMBRE_TIMEOUT_BUDGET_MS + NOMBRE_HOLD_MARGIN_MS */
  NOMBRE_HOLD_MS?: string
  /** Proxy auth of Modal: the same keys as /logo; they go only in the Modal-Key and Modal-Secret headers */
  MODAL_KEY?: string
  MODAL_SECRET?: string
}

export interface NombreSettings {
  modalUrl: string
  modalKey: string
  modalSecret: string
  budgetMs: number
}

const nonEmpty = (raw: string | undefined): string | null => (typeof raw === 'string' && raw.trim() ? raw.trim() : null)

/** The settings, or the names of the variables that are missing or wrong (D9: no defaults). */
export function nombreSettings(env: NombreEnv): NombreSettings | { missing: string[] } {
  const url = modalUrl(env.MODAL_NOMBRE_URL)
  const modalKey = nonEmpty(env.MODAL_KEY)
  const modalSecret = nonEmpty(env.MODAL_SECRET)
  const budgetMs = positiveInt(env.NOMBRE_TIMEOUT_BUDGET_MS)
  if (url === null || modalKey === null || modalSecret === null || budgetMs === null) {
    const checks: [string, unknown][] = [
      ['MODAL_NOMBRE_URL', url],
      ['MODAL_KEY', modalKey],
      ['MODAL_SECRET', modalSecret],
      ['NOMBRE_TIMEOUT_BUDGET_MS', budgetMs],
    ]
    return { missing: checks.filter(([, value]) => value === null).map(([name]) => name) }
  }
  return { modalUrl: url, modalKey, modalSecret, budgetMs }
}

// ─── What each text asks /nombre for (from `textos` of logo_plantillas.json) ─────────────────────────────────────────

export type RolTexto = 'nombre' | 'tagline' | 'sello'
export const ROLES_TEXTO: readonly RolTexto[] = ['nombre', 'tagline', 'sello']

export interface PlanTexto {
  /** 'titular' or 'texto': the font of the pair asked for, and the `rol` of /nombre */
  tipografia: 'titular' | 'texto'
  /** true: the treatment of the brief (box and spacing); false: "como viene", spacing normal */
  conTratamiento: boolean
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * `textos` of shared/ai/logo_plantillas.json, checked against what /nombre can do: a headline font always has a treatment
 * (/nombre asks for it), and "como viene" goes with normal spacing, a box with its own spacing. Anything else is a broken
 * configuration: it throws, it is not guessed.
 */
export function planDeTextos(textos: unknown): Record<RolTexto, PlanTexto> {
  if (!isObject(textos) || Object.keys(textos).sort().join() !== [...ROLES_TEXTO].sort().join()) {
    throw new Error(`textos de logo_plantillas.json: se esperaban exactamente ${ROLES_TEXTO.join(', ')}`)
  }
  const plan = {} as Record<RolTexto, PlanTexto>
  for (const rol of ROLES_TEXTO) {
    const t = textos[rol]
    if (!isObject(t)) throw new Error(`textos.${rol}: no es un objeto`)
    const { tipografia, caja, espaciado } = t
    if (tipografia !== 'titular' && tipografia !== 'texto') throw new Error(`textos.${rol}.tipografia: ${String(tipografia)}`)
    if (caja !== 'tratamiento' && caja !== 'como_viene') throw new Error(`textos.${rol}.caja: ${String(caja)}`)
    if (espaciado !== 'tratamiento' && espaciado !== 'normal') throw new Error(`textos.${rol}.espaciado: ${String(espaciado)}`)
    if ((caja === 'tratamiento') !== (espaciado === 'tratamiento')) {
      throw new Error(`textos.${rol}: la caja "${caja}" no va con el espaciado "${espaciado}"`)
    }
    if (tipografia === 'titular' && caja !== 'tratamiento') {
      throw new Error(`textos.${rol}: /nombre pide tratamiento para la titular, no puede ir "como viene"`)
    }
    plan[rol] = { tipografia, conTratamiento: caja === 'tratamiento' }
  }
  return plan
}

const TEXTO_DE: Readonly<Record<RolTexto, (logo: Logo) => string>> = {
  nombre: (logo) => logo.brand_name,
  tagline: (logo) => logo.tagline,
  sello: (logo) => logo.texto_sello,
}

export interface PedidoNombre {
  rol: RolTexto
  /** Exactly the body /nombre takes: par, texto, rol and (only with a treatment) tratamiento */
  body: Record<string, string | number>
}

/** The 3 requests of a logo. The text is the one of the brief; the pairs are the board's (the client says which). */
export function armarPedidos(plan: Record<RolTexto, PlanTexto>, logo: Logo, pares: { titular: number; texto: number }): PedidoNombre[] {
  return ROLES_TEXTO.map((rol) => ({
    rol,
    body: {
      par: plan[rol].tipografia === 'titular' ? pares.titular : pares.texto,
      texto: TEXTO_DE[rol](logo),
      rol: plan[rol].tipografia,
      ...(plan[rol].conTratamiento ? { tratamiento: logo.tratamiento_texto } : {}),
    },
  }))
}

// ─── The answer of /nombre ──────────────────────────────────────────────────

const TRATAMIENTOS: ReadonlySet<string> = new Set<TratamientoTexto>([
  'mayusculas-ajustado',
  'mayusculas-normal',
  'mayusculas-amplio',
  'minusculas-ajustado',
  'minusculas-normal',
  'titulo-ajustado',
  'titulo-normal',
])
const MAX_GLIFOS = 200
const MAX_D = 100_000
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

function leerGlifo(value: unknown): NombreGlifo | null {
  if (!isObject(value)) return null
  const { texto, x, avance, d } = value
  if (typeof texto !== 'string' || !isNumber(x) || !isNumber(avance)) return null
  if (d !== null && (typeof d !== 'string' || d.length === 0 || d.length > MAX_D)) return null
  return { texto, x, avance, d }
}

/** The 200 of /nombre cut down to what armarLogo uses, or null if it is not what /nombre promises (nombre.nombre()). */
export function leerContornos(data: Record<string, unknown> | null, rol: 'titular' | 'texto'): NombreContornos | null {
  if (data === null || data.rol !== rol || typeof data.texto !== 'string' || data.texto.length === 0) return null
  if (data.tratamiento !== null && (typeof data.tratamiento !== 'string' || !TRATAMIENTOS.has(data.tratamiento))) return null
  if (data.unidades_em !== 1000 || data.fill_rule !== 'nonzero') return null
  if (!Array.isArray(data.glifos) || data.glifos.length === 0 || data.glifos.length > MAX_GLIFOS) return null
  const glifos: NombreGlifo[] = []
  for (const g of data.glifos) {
    const leido = leerGlifo(g)
    if (leido === null) return null
    glifos.push(leido)
  }
  if (!glifos.some((g) => g.d !== null)) return null
  const m = data.metricas
  if (!isObject(m) || !isNumber(m.alto_mayuscula) || m.alto_mayuscula <= 0 || !isNumber(m.avance) || m.avance <= 0) return null
  return {
    texto: data.texto,
    tratamiento: data.tratamiento as TratamientoTexto | null,
    unidades_em: 1000,
    fill_rule: 'nonzero',
    glifos,
    metricas: { alto_mayuscula: m.alto_mayuscula, avance: m.avance },
  }
}

// ─── The 3 calls ────────────────────────────────────────────────────────────

/** One call to /nombre, for the log: never the text, the URL, a key or a glyph. */
export interface LlamadaNombre {
  rol: RolTexto
  resultado: 'ok' | 'error_pedido' | 'glifo_faltante' | 'http' | 'timeout' | 'red' | 'respuesta'
  status: number | null
  codigo: string | null
  ms: number
}

export type NombreResult =
  | { kind: 'ok'; nombre: NombreContornos; tagline: NombreContornos; sello: NombreContornos; llamadas: LlamadaNombre[] }
  /** A 400 of /nombre that is not about the text: our request is wrong */
  | { kind: 'error_pedido'; llamadas: LlamadaNombre[] }
  /** The font of the pair has no glyph for a character of the text (the AI wrote it) */
  | { kind: 'glifo_faltante'; llamadas: LlamadaNombre[] }
  | { kind: 'no_disponible'; llamadas: LlamadaNombre[] }

type Una = { llamada: LlamadaNombre; contornos: NombreContornos | null }

async function pedirUno(pedido: PedidoNombre, settings: NombreSettings, deadline: number, fetchFn: typeof fetch): Promise<Una> {
  const started = Date.now()
  const nota = (resultado: LlamadaNombre['resultado'], status: number | null, codigo: string | null): LlamadaNombre => ({
    rol: pedido.rol,
    resultado,
    status,
    codigo,
    ms: Date.now() - started,
  })
  const restante = deadline - started
  if (!Number.isFinite(restante) || restante <= 0) return { llamada: nota('timeout', null, null), contornos: null }
  const signal = AbortSignal.timeout(restante)
  let respuesta: { status: number; raw: string }
  try {
    respuesta = await postModal(fetchFn, settings.modalUrl, settings, pedido.body, signal)
  } catch {
    return { llamada: nota(signal.aborted ? 'timeout' : 'red', null, null), contornos: null }
  }
  const data = parseJson(respuesta.raw)
  if (respuesta.status === 400) {
    // modal-logo/afterhours_logo/pedidos.py: {"error": <stable code>, "detalle", ...}. The detail and `faltan` stay out of the log.
    const codigo = codigoModal400(data)
    return { llamada: nota(codigo === 'glifo_faltante' ? 'glifo_faltante' : 'error_pedido', 400, codigo), contornos: null }
  }
  if (respuesta.status !== 200) return { llamada: nota('http', respuesta.status, null), contornos: null }
  const contornos = leerContornos(data, pedido.body.rol as 'titular' | 'texto')
  if (contornos === null) return { llamada: nota('respuesta', 200, null), contornos: null }
  return { llamada: nota('ok', 200, null), contornos }
}

/** The 3 calls together. One that fails throws the whole logo away: with a name, tagline or seal missing there is nothing to assemble. */
export async function pedirNombres(
  pedidos: PedidoNombre[],
  settings: NombreSettings,
  deadline: number,
  fetchFn: typeof fetch,
): Promise<NombreResult> {
  const unas = await Promise.all(pedidos.map((pedido) => pedirUno(pedido, settings, deadline, fetchFn)))
  const llamadas = unas.map((u) => u.llamada)
  const hubo = (resultado: LlamadaNombre['resultado']) => llamadas.some((l) => l.resultado === resultado)
  if (hubo('error_pedido')) return { kind: 'error_pedido', llamadas }
  if (hubo('glifo_faltante')) return { kind: 'glifo_faltante', llamadas }
  const [nombre, tagline, sello] = unas.map((u) => u.contornos)
  if (nombre === null || tagline === null || sello === null || nombre === undefined || tagline === undefined || sello === undefined) {
    return { kind: 'no_disponible', llamadas }
  }
  return { kind: 'ok', nombre, tagline, sello, llamadas }
}
