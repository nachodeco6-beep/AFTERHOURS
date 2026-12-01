/**
 * The shape of the logo as the web reads it, from the Worker's answer (aiApi.ts) and from storage (saved.ts): one
 * reader for both, so a logo that is valid on the way in is valid on the way out. Pure, no DOM. Each reader returns a
 * clean copy, or null if the value isn't what the Worker's schema (shared/types.ts, schema v5) describes.
 */
import PLANTILLAS from '../../shared/ai/logo_plantillas.json' with { type: 'json' }
import type { Logo, LogoOption, LogoSmallVersion, NombreContornos, NombreGlifo } from '../../shared/types.ts'
import { svgEditable } from './svgEditable.ts'

/** The pairs of the board that draw the logo's texts: `fonts.display` for the headline ones, `fonts.text` for the text one. */
export interface ParesTablero {
  titular: number
  texto: number
}

/**
 * The outlined texts of a project (plan_W6.md, section 13): the name, the tagline, and the name and the text of the seal as
 * /logo-nombre drew them, with the key of what they were drawn for (`claveGlifos`), so that they are asked for again only when
 * that changes.
 */
export interface SavedGlifos {
  clave: string
  nombre: NombreContornos
  tagline: NombreContornos
  /** The brand name in the top arc of the seal: always mayusculas-amplio (Nacho, 30/11) */
  sello_nombre: NombreContornos
  /** The seal text in the bottom arc: always mayusculas-amplio */
  sello: NombreContornos
}

/** What is kept with a project about its logo (plan_W6.md, step 12, D-B). */
export interface SavedLogo {
  /** brandbook.logo exactly as /generate answered it: /logo only takes it unchanged. */
  brief: Logo
  /** The Worker's `logo_token` for that brief (`v1.<expiry in ms>.<HMAC>`). */
  token: string
  /** The option the visitor chose, whole (large + 16 + 32 px). The other options are not stored. */
  elegida: LogoOption | null
  /** dHash of every option that was shown (step 13 needs them without recomputing). */
  ofrecidas: string[]
  /** The name, tagline and seal outlined for the chosen symbol (v5). Null = not asked for yet, or dropped. */
  glifos: SavedGlifos | null
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): v is string => typeof v === 'string'
const oneOf = <T extends string>(values: readonly T[], v: unknown): v is T => values.includes(v as T)

const STROKES = ['heavy', 'bold', 'medium'] as const
const SHAPES = ['square', 'round', 'wide', 'tall'] as const
const DETAILS = ['simple', 'detailed'] as const
const TEXTURES = ['clean', 'rough'] as const
const TRATAMIENTOS = [
  'mayusculas-ajustado',
  'mayusculas-normal',
  'mayusculas-amplio',
  'minusculas-ajustado',
  'minusculas-normal',
  'titulo-ajustado',
  'titulo-normal',
] as const
const CASOS = ['cuadrado', 'ancho', 'alto'] as const

const DHASH = /^[0-9a-f]{16}$/
export const esDhash = (v: unknown): v is string => str(v) && DHASH.test(v)

/** A text with something in it: the schema asks for at least 1 character, and a text of only spaces says nothing. */
const lleno = (v: unknown): v is string => str(v) && v.trim() !== ''

/**
 * The `logo` of schema v5. The Worker validates the content (lengths, banned words); the web needs the shape, and that the texts
 * the schema asks to be non-empty (brand_name, subject, style, texto_sello, tagline) are not empty or blank.
 */
export function leerLogo(v: unknown): Logo | null {
  if (!isObj(v)) return null
  if (!lleno(v.brand_name) || !lleno(v.subject) || !lleno(v.style) || !lleno(v.texto_sello) || !lleno(v.tagline)) return null
  if (!oneOf(STROKES, v.stroke) || !oneOf(SHAPES, v.shape) || !oneOf(DETAILS, v.detail) || !oneOf(TEXTURES, v.texture)) return null
  if (!oneOf(TRATAMIENTOS, v.tratamiento_texto)) return null
  return {
    brand_name: v.brand_name,
    subject: v.subject,
    style: v.style,
    stroke: v.stroke,
    shape: v.shape,
    detail: v.detail,
    texture: v.texture,
    tratamiento_texto: v.tratamiento_texto,
    texto_sello: v.texto_sello,
    tagline: v.tagline,
  }
}

function leerChica(v: unknown): LogoSmallVersion | null {
  return isObj(v) && str(v.svg) && v.svg !== '' && typeof v.llega === 'boolean' ? { svg: v.svg, llega: v.llega } : null
}

/** One option of /logo, by shape (the SVG itself is checked by `opcionEditable`). */
export function leerOpcion(v: unknown): LogoOption | null {
  if (!isObj(v) || !isObj(v.chica)) return null
  const c16 = leerChica(v.chica['16'])
  const c32 = leerChica(v.chica['32'])
  if (!c16 || !c32) return null
  if (v.grilla !== 1 && v.grilla !== 2) return null
  if (typeof v.q !== 'number' || !Number.isInteger(v.q) || v.q < 1 || v.q > 4) return null
  if (!esDhash(v.dhash) || !oneOf(CASOS, v.caso) || !oneOf(TEXTURES, v.textura)) return null
  if (typeof v.nodos !== 'number' || !Number.isFinite(v.nodos) || v.nodos < 0) return null
  if (!str(v.svg) || v.svg === '') return null
  return { grilla: v.grilla, q: v.q, dhash: v.dhash, caso: v.caso, textura: v.textura, nodos: v.nodos, svg: v.svg, chica: { '16': c16, '32': c32 } }
}

/**
 * The node cap /procesar applies to the symbol, by the logo's detail and texture (plan_W6.md, step 7): 330 in
 * simple + clean, 1,000 in simple + rough, none in detailed (until L1). PROVISIONAL, the same numbers as the Worker.
 */
export function topeNodosDe(logo: Pick<Logo, 'detail' | 'texture'>): number | null {
  if (logo.detail === 'detailed') return null
  return logo.texture === 'rough' ? 1_000 : 330
}

/** The SVGs of an option the editor can open (section 10): black, and inside the node cap of its logo. */
export function opcionEditable(o: LogoOption, logo: Pick<Logo, 'detail' | 'texture'>, fill = '#000000'): boolean {
  const topeNodos = topeNodosDe(logo)
  return [o.svg, o.chica['16'].svg, o.chica['32'].svg].every((svg, i) => svgEditable(svg, { fill, topeNodos: i === 0 ? topeNodos : null }).length === 0)
}

// ─── The logo a project keeps ───────────────────────────────────────────────

/**
 * A logo as a project stores it, read once for everyone: saved.ts (opening a board) and aiLogo.restaurar (putting a logo in the
 * store) use this same reader, so what is kept and what is shown are the same logo. Anything that is not a whole logo (no brief,
 * a blank token) is null = no logo; a broken part of a good one falls back alone: a chosen option that is off the shape or does
 * not open in the editor (section 10) is dropped, bad fingerprints become none. Never throws, whatever it is given.
 */
export function leerLogoGuardado(v: unknown): SavedLogo | null {
  if (!isObj(v)) return null
  const brief = leerLogo(v.brief)
  if (!brief || !lleno(v.token)) return null
  const elegida = leerOpcion(v.elegida)
  return {
    brief,
    token: v.token,
    elegida: elegida && opcionEditable(elegida, brief) ? elegida : null,
    ofrecidas: Array.isArray(v.ofrecidas) && v.ofrecidas.every(esDhash) ? [...v.ofrecidas] : [],
    glifos: leerGlifosGuardados(v.glifos),
  }
}

// ─── The outlined texts of /logo-nombre (plan_W6.md, section 13) ────────────

const MAX_GLIFOS = 200
const MAX_D = 100_000
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

function leerGlifo(v: unknown): NombreGlifo | null {
  if (!isObj(v) || !str(v.texto) || !num(v.x) || !num(v.avance)) return null
  if (v.d !== null && (!str(v.d) || v.d === '' || v.d.length > MAX_D)) return null
  return { texto: v.texto, x: v.x, avance: v.avance, d: v.d }
}

/**
 * One outlined text (name, tagline or seal) as /logo-nombre answers it and as it is kept with a project: the same shape
 * the Worker checks (worker-ai/src/logo-nombre.ts). armarLogo checks the geometry again when it assembles; this is the
 * shape, so that what is on screen or in storage is something armarLogo can take.
 */
export function leerContornos(v: unknown): NombreContornos | null {
  if (!isObj(v) || !str(v.texto) || v.texto === '') return null
  if (v.tratamiento !== null && !oneOf(TRATAMIENTOS, v.tratamiento)) return null
  if (v.unidades_em !== 1000 || v.fill_rule !== 'nonzero') return null
  if (!Array.isArray(v.glifos) || v.glifos.length === 0 || v.glifos.length > MAX_GLIFOS) return null
  const glifos = v.glifos.map(leerGlifo)
  if (glifos.some((g) => g === null) || !glifos.some((g) => g !== null && g.d !== null)) return null
  const m = v.metricas
  if (!isObj(m) || !num(m.alto_mayuscula) || m.alto_mayuscula <= 0 || !num(m.avance) || m.avance <= 0) return null
  return {
    texto: v.texto,
    tratamiento: v.tratamiento,
    unidades_em: 1000,
    fill_rule: 'nonzero',
    glifos: glifos as NombreGlifo[],
    metricas: { alto_mayuscula: m.alto_mayuscula, avance: m.avance },
  }
}

/** The font setup `textos` of logo_plantillas.json as one short text: if Nacho changes a line of it, the glyphs drawn before are out of date. */
const textosClave = (textos: typeof PLANTILLAS.textos): string =>
  (['nombre', 'tagline', 'sello_nombre', 'sello'] as const).map((rol) => `${textos[rol].tipografia}/${textos[rol].caja}/${textos[rol].espaciado}`).join(';')

/**
 * The treatment a text of the seal is ALWAYS drawn with (`textos` of logo_plantillas.json: fixed box and spacing, "mayusculas-amplio"
 * today), or null if that text follows the brief or goes "como viene". The answer of /logo-nombre is not taken with another one.
 */
export function tratamientoFijo(rol: 'sello_nombre' | 'sello', textos: typeof PLANTILLAS.textos = PLANTILLAS.textos): string | null {
  const t = textos[rol]
  return t.caja === 'tratamiento' || t.caja === 'como_viene' ? null : `${t.caja}-${t.espaciado}`
}

/**
 * What the outlined texts depend on: the 4 texts and the treatment of the (signed) brief, the two pairs of the board, and the
 * font setup of logo_plantillas.json. Same key = same glyphs, so asking again is pointless (plan_W6.md, section 13).
 */
export function claveGlifos(brief: Logo, pares: ParesTablero, textos: typeof PLANTILLAS.textos = PLANTILLAS.textos): string {
  return JSON.stringify([brief.brand_name, brief.tagline, brief.texto_sello, brief.tratamiento_texto, pares.titular, pares.texto, textosClave(textos)])
}

/** The stored glyphs; anything that isn't whole is null (the glyphs are dropped as a field: the rest of the logo stays). */
export function leerGlifosGuardados(v: unknown): SavedGlifos | null {
  if (!isObj(v) || !str(v.clave) || v.clave === '') return null
  const nombre = leerContornos(v.nombre)
  const tagline = leerContornos(v.tagline)
  const selloNombre = leerContornos(v.sello_nombre)
  const sello = leerContornos(v.sello)
  return nombre && tagline && selloNombre && sello ? { clave: v.clave, nombre, tagline, sello_nombre: selloNombre, sello } : null
}
