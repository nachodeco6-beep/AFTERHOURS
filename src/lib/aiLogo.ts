/**
 * The AI logo as web logic (W6, step 12), pure and DOM-free: the request's states, the options of the last answer, the
 * option chosen, and the symbol recolored for the board's palette. Talking to the Worker is aiApi.ts (`generateLogo`);
 * wiring into React is the provider and `useAiLogo`.
 *
 * It is a small store (getSnapshot/subscribe) instead of React state so the rule that matters can be tested without a
 * browser: recoloring for another palette asks for NOTHING (`vista` and `descarga` never reach `fetch`).
 *
 * What it handles is the symbol alone (`data-ah-variante="simbolo"`): the full logo with name, tagline and seal needs
 * the glyphs of /nombre, which the Worker doesn't proxy yet (plan_W6.md, step 12c).
 */
import type { LogoOption, QuotaInfo } from '../../shared/types.ts'
import { AiFailure, generateLogo, tokenVenceEn, type AiFailureCode, type AiTransport } from './aiApi.ts'
import { leerLogo, opcionEditable, type SavedLogo } from './logoShape.ts'
import { contraste, masClaro, masOscuro } from './logoArmado.ts'
import { TurnstileError } from './turnstileError.ts'

/** The request's state. `ready` = options just arrived and wait to be chosen; a restored project is `idle` with its logo. */
export type EstadoLogo =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready' }
  /** No logo attempts left: the visitor's own, or the global cap. Same shape as the text one (W3a). */
  | { status: 'sin-intentos'; reason: 'propios' | 'global'; resetAt: string | null }
  /** Anything else. The board is never touched: the classic web keeps working (D8). */
  | { status: 'error'; code: AiFailureCode }

/** Why it can't ask for options right now (null when it can). */
export type MotivoNoPuede = 'sin-propuesta' | 'token-vencido' | 'sin-intentos' | 'cargando'

export interface LogoSnapshot {
  estado: EstadoLogo
  /** What a project keeps: the brief, its token, the chosen option and the fingerprints shown. Null = no proposal. */
  guardado: SavedLogo | null
  /** The options of the last answer, to choose from. Not saved: only the chosen one is. */
  opciones: LogoOption[]
  /** The logo quota (not the text one). Null until the first answer or error of /logo (the Worker has no way to ask before). */
  cupo: QuotaInfo | null
  puedePedir: boolean
  motivo: MotivoNoPuede | null
}

/** The chosen symbol painted for a palette. All the SVGs open in the editor (section 10 of plan_W6.md): tests/aiLogo.test.ts checks it. */
export interface VistaLogo {
  /** The darkest color of the palette (as in logoArmado.armarLogo), lowercase `#rrggbb`. */
  color: string
  /** The lightest one: what the logo is shown over. */
  fondo: string
  contraste: number
  grande: string
  chica: { '16': string; '32': string }
}

export interface ArchivoLogo {
  nombre: string
  tipo: 'image/svg+xml'
  svg: string
}

export interface LogoStoreDeps {
  transport: AiTransport
  clientId: () => string
  /** ms since epoch; tests move it. */
  ahora?: () => number
}

export interface LogoStore {
  getSnapshot(): LogoSnapshot
  subscribe(listener: () => void): () => void
  /** Puts a logo in (a project opened, a proposal applied) or empties it (null). Drops any answer still on its way. */
  restaurar(guardado: SavedLogo | null): void
  /** One request for options, with a fresh Turnstile token. Never throws for what the Worker or the network do. */
  pedir(getTurnstile: () => Promise<string>): Promise<void>
  /** Chooses an option of the last answer. False (and nothing changes) if there is none at that index. */
  elegir(indice: number): boolean
  /** The chosen symbol in the color of the palette. Asks for nothing. Null with no chosen option. */
  vista(colores: string[]): VistaLogo | null
  /** The chosen symbol as a file to save, checked with svg_editable. Asks for nothing. Null with no chosen option. */
  descarga(colores: string[]): ArchivoLogo | null
}

const HEX = /^#[0-9A-Fa-f]{6}$/
const PAINT = /( fill| stroke)="#[0-9a-f]{6}"/g

/** Rewrites the fill (and the stroke of the small versions) of every path. The geometry is not touched. */
export function recolorear(svg: string, hex: string): string {
  if (!HEX.test(hex)) throw new Error(`color no válido: ${hex}`)
  const color = hex.toLowerCase()
  return svg.replace(PAINT, `$1="${color}"`)
}

/** `faro-simbolo.svg`: the brand name without accents or symbols (at most 40 characters of it). */
export function nombreArchivo(marca: string): string {
  const base =
    marca
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40)
      .replace(/-+$/, '') || 'logo'
  return `${base}-simbolo.svg`
}

/**
 * The logo a proposal brings to the project: its brief and the Worker's token, nothing chosen yet. Null if either is
 * missing or the brief is off the schema (an older Worker with no logo, a broken answer): the board is then the classic one.
 */
export function logoDePropuesta(p: { brandbook: { logo?: unknown }; logo_token?: unknown }): SavedLogo | null {
  const brief = leerLogo(p.brandbook.logo)
  if (!brief || typeof p.logo_token !== 'string' || p.logo_token === '') return null
  return { brief, token: p.logo_token, elegida: null, ofrecidas: [] }
}

const editable = (o: LogoOption, brief: SavedLogo['brief']) => opcionEditable(o, brief)

export function createLogoStore({ transport, clientId, ahora = Date.now }: LogoStoreDeps): LogoStore {
  const oyentes = new Set<() => void>()
  let guardado: SavedLogo | null = null
  let opciones: LogoOption[] = []
  let cupo: QuotaInfo | null = null
  let estado: EstadoLogo = { status: 'idle' }
  /** The Worker refused this token (403 logo_token_invalid): asking again with it is pointless. */
  let tokenRechazado = false
  /** Bumped by every restore, so an answer for a logo that is gone is dropped. */
  let generacion = 0
  let snapshot: LogoSnapshot

  const motivoDe = (): MotivoNoPuede | null => {
    if (estado.status === 'loading') return 'cargando'
    if (guardado === null) return 'sin-propuesta'
    const vence = tokenVenceEn(guardado.token)
    if (tokenRechazado || vence === null || vence <= ahora()) return 'token-vencido'
    if (estado.status === 'sin-intentos') return 'sin-intentos'
    return null
  }

  const armar = (): LogoSnapshot => {
    const motivo = motivoDe()
    return { estado, guardado, opciones, cupo, puedePedir: motivo === null, motivo }
  }
  snapshot = armar()

  const publicar = () => {
    snapshot = armar()
    for (const oyente of [...oyentes]) oyente()
  }

  const elegida = (): { opcion: LogoOption; brief: SavedLogo['brief'] } | null =>
    guardado?.elegida ? { opcion: guardado.elegida, brief: guardado.brief } : null

  const vista = (colores: string[]): VistaLogo | null => {
    const e = elegida()
    if (!e) return null
    if (colores.length === 0) throw new Error('la paleta no tiene colores')
    const oscuro = masOscuro(colores)
    const claro = masClaro(colores)
    const color = oscuro.toLowerCase()
    return {
      color,
      fondo: claro.toLowerCase(),
      contraste: contraste(oscuro, claro),
      grande: recolorear(e.opcion.svg, color),
      chica: { '16': recolorear(e.opcion.chica['16'].svg, color), '32': recolorear(e.opcion.chica['32'].svg, color) },
    }
  }

  return {
    getSnapshot: () => snapshot,

    subscribe(listener) {
      oyentes.add(listener)
      return () => void oyentes.delete(listener)
    },

    restaurar(nuevo) {
      generacion++
      // a stored option that no longer opens in the editor is dropped; the rest of the logo stays
      guardado = nuevo && { ...nuevo, elegida: nuevo.elegida && editable(nuevo.elegida, nuevo.brief) ? nuevo.elegida : null }
      opciones = []
      cupo = null
      estado = { status: 'idle' }
      tokenRechazado = false
      publicar()
    },

    async pedir(getTurnstile) {
      if (!snapshot.puedePedir || guardado === null) return
      const mia = generacion
      const { brief, token } = guardado
      estado = { status: 'loading' }
      publicar()
      const vigente = () => generacion === mia
      let turnstileToken: string
      try {
        turnstileToken = await getTurnstile()
      } catch (err) {
        if (!vigente()) return
        estado = { status: 'error', code: err instanceof TurnstileError && err.reason === 'script' ? 'network' : 'captcha_failed' }
        publicar()
        // the widget failing is expected; anything else is a bug and must not be hidden
        if (!(err instanceof TurnstileError)) throw err
        return
      }
      try {
        const res = await generateLogo({ clientId: clientId(), turnstileToken, logo: brief, logo_token: token }, transport)
        if (!vigente() || guardado === null) return
        opciones = res.opciones
        cupo = { remaining: res.remaining, resetAt: res.resetAt }
        guardado = { ...guardado, ofrecidas: [...new Set([...guardado.ofrecidas, ...res.opciones.map((o) => o.dhash)])] }
        estado = { status: 'ready' }
        publicar()
      } catch (err) {
        if (!vigente()) return
        if (!(err instanceof AiFailure)) {
          estado = { status: 'error', code: 'bad_response' }
          publicar()
          throw err
        }
        if (err.remaining !== null) cupo = { remaining: err.remaining, resetAt: err.resetAt }
        if (err.code === 'logo_token_invalid') tokenRechazado = true
        estado =
          err.code === 'quota_exceeded' || err.code === 'global_limit'
            ? { status: 'sin-intentos', reason: err.code === 'global_limit' ? 'global' : 'propios', resetAt: err.resetAt }
            : { status: 'error', code: err.code }
        publicar()
      }
    },

    elegir(indice) {
      const opcion = Number.isInteger(indice) ? opciones[indice] : undefined
      if (!opcion || guardado === null) return false
      guardado = { ...guardado, elegida: opcion }
      publicar()
      return true
    },

    vista,

    descarga(colores) {
      const e = elegida()
      const v = vista(colores)
      if (!e || !v) return null
      // it opens in the editor because the option was checked on the way in (aiApi, restaurar) and only the paint changes;
      // tests/aiLogo.test.ts checks the file that leaves with svgEditable
      return { nombre: nombreArchivo(e.brief.brand_name), tipo: 'image/svg+xml', svg: v.grande }
    },
  }
}
