import { readFileSync } from 'node:fs'
import type { Logo, LogoNombreResponse, LogoOption, NombreContornos, Photo } from '../shared/types.ts'

/** A fake Photo for unit tests only (never shown in the app). */
export function photo(id: string, opts: { w?: number; h?: number; color?: string | null; author?: string } = {}): Photo {
  const { w = 4000, h = 3000, color = '#808080', author = `author-${id}` } = opts
  return {
    id: `unsplash:${id}`,
    source: 'unsplash',
    width: w,
    height: h,
    color,
    alt: `test ${id}`,
    urls: { thumb: `t/${id}`, small: `s/${id}`, regular: `r/${id}`, full: `f/${id}` },
    author: { name: author, profileUrl: `https://unsplash.com/@${author}` },
    pageUrl: `https://unsplash.com/photos/${id}`,
    unsplashId: id,
  }
}

export const L = { w: 6000, h: 4000 } // landscape
export const P = { w: 4000, h: 6000 } // portrait
export const S = { w: 4000, h: 4000 } // square

// ─── Logo: opciones reales de L0 (tests/fixtures/logo_armado_entrada.json) ──────
interface SimboloFixture {
  id: string
  caso: LogoOption['caso']
  dhash: string
  nodos: number
  svg: string
  chica: { '16': { svg: string; llega: boolean }; '32': { svg: string; llega: boolean } }
}
const SIMBOLOS = (
  JSON.parse(readFileSync(new URL('./fixtures/logo_armado_entrada.json', import.meta.url), 'utf8')) as { simbolos: Record<string, SimboloFixture> }
).simbolos

/** Una opción de `/logo` hecha con un símbolo real de L0 (0 cuadrado, 1 ancho, 2 alto): el SVG que entrega `/procesar`, no uno escrito a mano. */
export function opcionReal(i: 0 | 1 | 2, over: Partial<LogoOption> = {}): LogoOption {
  const s = SIMBOLOS[String(i)]
  return { grilla: 1, q: i + 1, dhash: s.dhash, caso: s.caso, textura: 'clean', nodos: s.nodos, svg: s.svg, chica: s.chica, ...over }
}

/** El `logo` del schema v5 que usan los tests (la forma, no una salida de modelo). */
export const LOGO_BRIEF: Logo = {
  brand_name: 'Faro',
  subject: 'a lighthouse beam sweeping over a wave',
  style: 'geometric, rounded corners',
  stroke: 'bold',
  shape: 'square',
  detail: 'simple',
  texture: 'clean',
  tratamiento_texto: 'titulo-normal',
  texto_sello: 'FARO · MAR ABIERTO',
  tagline: 'Luz para navegar',
}

// ─── Logo completo: los glifos reales de `nombre.py` (tests/fixtures/logo_armado_entrada.json) ──────
interface ContornosFixture {
  texto: string
  tratamiento: NombreContornos['tratamiento']
  unidades_em: number
  fill_rule: string
  glifos: NombreContornos['glifos']
  metricas: { alto_mayuscula: number; avance: number }
}
const ENTRADA = JSON.parse(readFileSync(new URL('./fixtures/logo_armado_entrada.json', import.meta.url), 'utf8')) as {
  nombres: Record<string, ContornosFixture>
  tagline: ContornosFixture
  /** El nombre y el texto del sello, los dos en mayúsculas con espaciado amplio (Nacho, 30/11) */
  sello: { nombre: ContornosFixture; texto: ContornosFixture }
}

/** Lo que `/nombre` da para un texto, recortado a lo que entrega `/logo-nombre` (NombreContornos): glifos reales, no escritos a mano. */
function contornos(f: ContornosFixture): NombreContornos {
  return {
    texto: f.texto,
    tratamiento: f.tratamiento,
    unidades_em: 1000,
    fill_rule: 'nonzero',
    glifos: f.glifos,
    metricas: { alto_mayuscula: f.metricas.alto_mayuscula, avance: f.metricas.avance },
  }
}

/** Una respuesta de `/logo-nombre` (sin el cupo) con el nombre `corto`, el tagline y el nombre y el texto del sello de la fixture. */
export function contornosReales(
  nombre: 'corto' | 'medio' | 'largo' | 'musgo' | 'descendentes' = 'corto',
): Pick<LogoNombreResponse, 'nombre' | 'tagline' | 'sello_nombre' | 'sello'> {
  return {
    nombre: contornos(ENTRADA.nombres[nombre]),
    tagline: contornos(ENTRADA.tagline),
    sello_nombre: contornos(ENTRADA.sello.nombre),
    sello: contornos(ENTRADA.sello.texto),
  }
}
