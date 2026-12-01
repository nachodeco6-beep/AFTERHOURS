/**
 * The AI logo as web logic (W6, step 12), pure and DOM-free: the request's states, the options of the last answer, the
 * option chosen, and the symbol recolored for the board's palette. Talking to the Worker is aiApi.ts (`generateLogo`);
 * wiring into React is the provider and `useAiLogo`.
 *
 * It is a small store (getSnapshot/subscribe) instead of React state so the rule that matters can be tested without a
 * browser: recoloring for another palette asks for NOTHING (`vista` and `descarga` never reach `fetch`).
 *
 * Two things on top of the symbol (`data-ah-variante="simbolo"`): the symbol alone, which is what is recolored and downloaded
 * while there are no glyphs, and (step 12c) the full logo: with the name, tagline and seal outlined by /logo-nombre (`armar`)
 * the 8 variants of armarLogo come out for any palette, again without asking for anything (`armado`, `descargas`).
 */
import type { Brandbook, LogoOption, Logo, QuotaInfo } from '../../shared/types.ts'
import { AiFailure, generateLogo, generateLogoNombre, tokenVenceEn, type AiFailureCode, type AiTransport } from './aiApi.ts'
import { claveGlifos, leerLogo, leerLogoGuardado, topeNodosDe, type ParesTablero, type SavedGlifos, type SavedLogo } from './logoShape.ts'
import { armarLogo, contraste, masClaro, masOscuro, VARIANTES, type LogoArmado, type Variante } from './logoArmado.ts'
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

/** The state of the request of the outlined texts (/logo-nombre): its own, apart from the options' one. */
export type EstadoNombre =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready' }
  | { status: 'sin-intentos'; reason: 'propios' | 'global'; resetAt: string | null }
  | { status: 'error'; code: AiFailureCode }

/** Why it can't ask for the outlined texts right now (null when it can, or when it already has them). */
export type MotivoNoPuedeArmar = 'sin-propuesta' | 'sin-eleccion' | 'token-vencido' | 'sin-intentos' | 'cargando'

/** The outlined texts of the project: none yet, the ones for the board's current pairs, or the ones for other pairs or texts. */
export type EstadoGlifos = 'ninguno' | 'vigentes' | 'desactualizados'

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
  /** /logo-nombre (step 12c) */
  nombre: EstadoNombre
  /** The quota of /logo-nombre (not the logo or the text one). Null until its first answer or error. */
  cupoNombre: QuotaInfo | null
  glifos: EstadoGlifos
  puedeArmar: boolean
  motivoArmar: MotivoNoPuedeArmar | null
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

/** One of the 8 variants as a file to save. */
export interface ArchivoVariante extends ArchivoLogo {
  variante: Variante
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
  /**
   * The pairs the board draws its fonts with, so the glyphs drawn for other pairs show up as `desactualizados`. Call it when
   * the board's fonts change. Null = unknown (the glyphs count as current: nothing to compare with).
   */
  fijarPares(pares: ParesTablero | null): void
  /**
   * The name, tagline and seal outlined, for the chosen symbol and these pairs. Asks nothing if it already has the glyphs of
   * this same name, tagline, treatment and pairs: 0 requests and no Turnstile token. Never throws for what the Worker or the
   * network do; the board is never touched.
   */
  armar(getTurnstile: () => Promise<string>, pares: ParesTablero): Promise<void>
  /** The 8 variants for the palette, or null with no chosen option, no glyphs or glyphs out of date. Asks for nothing. */
  armado(colores: string[]): LogoArmado | null
  /** The 8 variants as files to save (empty when `armado` is null). Asks for nothing. */
  descargas(colores: string[]): ArchivoVariante[]
}

const HEX = /^#[0-9A-Fa-f]{6}$/
const PATH = /<path\b[^>]*>/g
const PAINT = /( fill| stroke)="#[0-9a-f]{6}"/g

/**
 * Rewrites the fill (and the stroke of the small versions) of every `<path>`, and nothing else: text outside the paths (the
 * `<title>` with the brand name, which can say anything) is not paint. The geometry is not touched.
 */
export function recolorear(svg: string, hex: string): string {
  if (!HEX.test(hex)) throw new Error(`color no válido: ${hex}`)
  const color = hex.toLowerCase()
  return svg.replace(PATH, (etiqueta) => etiqueta.replace(PAINT, `$1="${color}"`))
}

/**
 * The pairs that draw the logo's texts: the headline pair and the text pair of the fonts the visitor picked in the Type Lab;
 * without a pick, the pair the AI proposed for the board (the logo only exists with a proposal applied). None with neither.
 */
export function paresDeTablero(fonts: { display: number; text: number } | null, ai: Pick<Brandbook, 'pair_id'> | null): ParesTablero | null {
  if (fonts) return { titular: fonts.display, texto: fonts.text }
  return ai ? { titular: ai.pair_id, texto: ai.pair_id } : null
}

/** The brand name without accents or symbols (at most 40 characters of it), for a file name. */
function base(marca: string): string {
  return (
    marca
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40)
      .replace(/-+$/, '') || 'logo'
  )
}

/** `faro-simbolo.svg` */
export function nombreArchivo(marca: string): string {
  return `${base(marca)}-simbolo.svg`
}

/** `faro-horizontal-tagline.svg`, `faro-isotipo-16.svg`… */
export function nombreVariante(marca: string, variante: Variante): string {
  return `${base(marca)}-${variante}.svg`
}

/**
 * The logo a proposal brings to the project: its brief and the Worker's token, nothing chosen yet. Null if either is
 * missing or the brief is off the schema (an older Worker with no logo, a broken answer): the board is then the classic one.
 */
export function logoDePropuesta(p: { brandbook: { logo?: unknown }; logo_token?: unknown }): SavedLogo | null {
  const brief = leerLogo(p.brandbook.logo)
  if (!brief || typeof p.logo_token !== 'string' || p.logo_token.trim() === '') return null
  return { brief, token: p.logo_token, elegida: null, ofrecidas: [], glifos: null }
}

/** Any two palette colors: only the geometry is checked with it, which does not depend on the color. */
const PALETA_DE_PRUEBA = ['#000000', '#ffffff']

/** armarLogo with the chosen symbol and these glyphs. It throws if they do not assemble (the error says why). */
function ensamblar(opcion: LogoOption, glifos: SavedGlifos, brief: Logo, colores: string[]): LogoArmado {
  return armarLogo({
    simbolo: { svg: opcion.svg, chica: opcion.chica },
    nombre: glifos.nombre,
    tagline: glifos.tagline,
    sello: { nombre: glifos.sello_nombre, texto: glifos.sello },
    colores,
    titulo: brief.brand_name,
    topeNodos: topeNodosDe(brief),
  })
}

/** Glyphs that assemble with this symbol, or null: what is stored or answered is only kept if the logo can really be built from it. */
function glifosQueArman(opcion: LogoOption | null, glifos: SavedGlifos | null, brief: Logo): SavedGlifos | null {
  if (glifos === null) return null
  if (opcion === null) return glifos // no symbol to try with yet: it is tried when one is chosen
  try {
    ensamblar(opcion, glifos, brief, PALETA_DE_PRUEBA)
    return glifos
  } catch {
    return null
  }
}

export function createLogoStore({ transport, clientId, ahora = Date.now }: LogoStoreDeps): LogoStore {
  const oyentes = new Set<() => void>()
  let guardado: SavedLogo | null = null
  let opciones: LogoOption[] = []
  let cupo: QuotaInfo | null = null
  let estado: EstadoLogo = { status: 'idle' }
  /** The Worker refused this token (403 logo_token_invalid): asking again with it is pointless. */
  let tokenRechazado = false
  let estadoNombre: EstadoNombre = { status: 'idle' }
  let cupoNombre: QuotaInfo | null = null
  /** The pairs of the board's fonts (fijarPares / armar). Null = unknown. */
  let pares: ParesTablero | null = null
  let cacheArmado: { clave: string; armado: LogoArmado } | null = null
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

  /** Sets the board's pairs; true if they changed (the caller publishes). */
  const cambiarPares = (nuevos: ParesTablero | null): boolean => {
    const igual = nuevos === pares || (nuevos !== null && pares !== null && nuevos.titular === pares.titular && nuevos.texto === pares.texto)
    if (!igual) pares = nuevos && { titular: nuevos.titular, texto: nuevos.texto }
    return !igual
  }

  const estadoGlifos = (): EstadoGlifos => {
    if (guardado === null || guardado.glifos === null) return 'ninguno'
    return pares !== null && guardado.glifos.clave !== claveGlifos(guardado.brief, pares) ? 'desactualizados' : 'vigentes'
  }

  /** Why it can't ask for the outlined texts; null when it can (or when there is nothing to ask: it already has them). */
  const motivoArmarDe = (): MotivoNoPuedeArmar | null => {
    if (estado.status === 'loading' || estadoNombre.status === 'loading') return 'cargando'
    if (guardado === null) return 'sin-propuesta'
    if (guardado.elegida === null) return 'sin-eleccion'
    if (estadoGlifos() === 'vigentes') return null
    const vence = tokenVenceEn(guardado.token)
    if (tokenRechazado || vence === null || vence <= ahora()) return 'token-vencido'
    if (estadoNombre.status === 'sin-intentos') return 'sin-intentos'
    return null
  }

  /** A "no attempts left" is the browser's, not the board's: it ends by itself when the Worker says the attempts are back. */
  const reinicioPasado = (resetAt: string | null): boolean => resetAt !== null && Date.parse(resetAt) <= ahora()

  /** Forgets the "no attempts left" (and the quota that came with it) whose reset time has passed, without reloading the page. */
  const soltarCuposVencidos = () => {
    if (estado.status === 'sin-intentos' && reinicioPasado(estado.resetAt)) {
      estado = { status: 'idle' }
      cupo = null
    }
    if (estadoNombre.status === 'sin-intentos' && reinicioPasado(estadoNombre.resetAt)) {
      estadoNombre = { status: 'idle' }
      cupoNombre = null
    }
  }

  const calcular = (): LogoSnapshot => {
    const motivo = motivoDe()
    const motivoArmar = motivoArmarDe()
    return {
      estado,
      guardado,
      opciones,
      cupo,
      puedePedir: motivo === null,
      motivo,
      nombre: estadoNombre,
      cupoNombre,
      glifos: estadoGlifos(),
      puedeArmar: motivoArmar === null,
      motivoArmar,
    }
  }
  snapshot = calcular()

  const publicar = () => {
    snapshot = calcular()
    for (const oyente of [...oyentes]) oyente()
  }

  /** True if what the snapshot says is no longer true now (the clock moved: a token expired, a reset time came). */
  const snapshotViejo = (): boolean => {
    const ahoraSnapshot = calcular()
    return (Object.keys(ahoraSnapshot) as (keyof LogoSnapshot)[]).some((k) => ahoraSnapshot[k] !== snapshot[k])
  }

  const elegida = (): { opcion: LogoOption; brief: SavedLogo['brief'] } | null =>
    guardado?.elegida ? { opcion: guardado.elegida, brief: guardado.brief } : null

  const vista = (colores: string[]): VistaLogo | null => {
    const e = elegida()
    if (!e) return null
    // a palette of fewer than 2 colors is refused by masOscuro/masClaro, with its own error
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
      // read with the same reader as a saved board (saved.ts): what is not a whole logo is no logo, and a broken part of a good
      // one falls back alone (a chosen option that does not open in the editor, bad fingerprints)
      const leido = leerLogoGuardado(nuevo)
      // glyphs that don't assemble with the symbol are dropped too, and nothing else of the logo
      guardado = leido && { ...leido, glifos: glifosQueArman(leido.elegida, leido.glifos, leido.brief) }
      opciones = []
      // the quota is the browser's, not the board's: neither it nor a "no attempts left" goes away with the board
      soltarCuposVencidos()
      if (estado.status !== 'sin-intentos') estado = { status: 'idle' }
      if (estadoNombre.status !== 'sin-intentos') estadoNombre = { status: 'idle' }
      tokenRechazado = false
      publicar()
    },

    async pedir(getTurnstile) {
      // the clock is looked at now, not at the last snapshot: a token can expire (or a reset time come) with the tab open
      soltarCuposVencidos()
      if (motivoDe() !== null || guardado === null) {
        if (snapshotViejo()) publicar()
        return
      }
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
      guardado = { ...guardado, elegida: opcion, glifos: glifosQueArman(opcion, guardado.glifos, guardado.brief) }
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

    fijarPares(nuevos) {
      if (cambiarPares(nuevos)) publicar()
    },

    async armar(getTurnstile, nuevos) {
      cambiarPares(nuevos)
      soltarCuposVencidos() // the clock is looked at now, as in pedir
      // what it does not ask for still has to tell the listeners if the pairs it was given changed what is current, or if the clock did
      const sinPedir = () => {
        if (snapshotViejo()) publicar()
      }
      if (guardado === null || guardado.elegida === null) return sinPedir()
      if (estadoGlifos() === 'vigentes') return sinPedir() // the same name, tagline, treatment and pairs: nothing to ask
      if (motivoArmarDe() !== null) return sinPedir()
      const mia = generacion
      const { brief, token } = guardado
      const vigente = () => generacion === mia
      estadoNombre = { status: 'loading' }
      publicar()
      let turnstileToken: string
      try {
        turnstileToken = await getTurnstile()
      } catch (err) {
        if (!vigente()) return
        estadoNombre = { status: 'error', code: err instanceof TurnstileError && err.reason === 'script' ? 'network' : 'captcha_failed' }
        publicar()
        if (!(err instanceof TurnstileError)) throw err
        return
      }
      try {
        const res = await generateLogoNombre(
          { clientId: clientId(), turnstileToken, logo: brief, logo_token: token, par_titular: nuevos.titular, par_texto: nuevos.texto },
          transport,
        )
        if (!vigente() || guardado === null) return
        cupoNombre = { remaining: res.remaining, resetAt: res.resetAt }
        const glifos: SavedGlifos = {
          clave: claveGlifos(brief, nuevos), nombre: res.nombre, tagline: res.tagline, sello_nombre: res.sello_nombre, sello: res.sello,
        }
        if (glifosQueArman(guardado.elegida, glifos, brief) === null) {
          // the Worker's contract broke (the glyphs do not assemble): it is not kept, and it is shown as a failure
          estadoNombre = { status: 'error', code: 'bad_response' }
        } else {
          guardado = { ...guardado, glifos }
          estadoNombre = { status: 'ready' }
        }
        publicar()
      } catch (err) {
        if (!vigente()) return
        if (!(err instanceof AiFailure)) {
          estadoNombre = { status: 'error', code: 'bad_response' }
          publicar()
          throw err
        }
        if (err.remaining !== null) cupoNombre = { remaining: err.remaining, resetAt: err.resetAt }
        if (err.code === 'logo_token_invalid') tokenRechazado = true
        estadoNombre =
          err.code === 'quota_exceeded' || err.code === 'global_limit'
            ? { status: 'sin-intentos', reason: err.code === 'global_limit' ? 'global' : 'propios', resetAt: err.resetAt }
            : { status: 'error', code: err.code }
        publicar()
      }
    },

    armado(colores) {
      const e = elegida()
      if (!e || guardado?.glifos == null || estadoGlifos() !== 'vigentes') return null
      const clave = JSON.stringify([colores.map((c) => c.toLowerCase()), e.opcion.dhash, e.opcion.q, e.opcion.grilla, guardado.glifos.clave])
      if (cacheArmado?.clave === clave) return cacheArmado.armado
      const armado = ensamblar(e.opcion, guardado.glifos, e.brief, colores)
      cacheArmado = { clave, armado }
      return armado
    },

    descargas(colores) {
      const armado = this.armado(colores)
      if (armado === null || guardado === null) return []
      const marca = guardado.brief.brand_name
      return VARIANTES.map((variante) => ({ variante, nombre: nombreVariante(marca, variante), tipo: 'image/svg+xml' as const, svg: armado.variantes[variante].svg }))
    },
  }
}
