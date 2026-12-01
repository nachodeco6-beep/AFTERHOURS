// W6, paso 11: armado del logo en la web (plan de W6, sección 12; medidas en shared/ai/logo_plantillas.json).
// Función pura, sin red ni DOM: el símbolo de /logo (SVG grande negro y chicas de 16 y 32 px), los glifos de /nombre
// (nombre, tagline y texto del sello) y la paleta -> un SVG editable por variante (sección 10), todos chequeados con
// svgEditable (o lanza un error: no se esconde).
//
// Unidad: U = alto de la caja del símbolo = unidad_px. Las cajas son las de tinta exactas de los paths (cajaD, con los
// extremos de las curvas). Los glifos vienen en 1000 unidades por em, con la y hacia abajo y la línea de base en y = 0.
// Las medidas de V5-N son las provisionales de Nacho (25/11); lo demás está marcado PROVISIONAL en el JSON y en el plan.

import PLANTILLAS from '../../shared/ai/logo_plantillas.json' with { type: 'json' }
import { hexToRgb, luminance } from './color.ts'
import {
  armar, CASOS, contarNodos, leerXml, numero, svgEditable, SVG_NS, TRATAMIENTOS, VERSION, type Caso, type Nodo,
} from './svgEditable.ts'

export { PLANTILLAS }

export const VARIANTES = [
  'horizontal', 'horizontal-tagline', 'vertical', 'vertical-tagline', 'sello', 'isotipo', 'isotipo-16', 'isotipo-32',
] as const
export type Variante = (typeof VARIANTES)[number]
export type Rol = 'nombre' | 'tagline' | 'sello'

export interface Glifo {
  texto: string
  x: number
  avance: number
  d: string | null
}

/** Lo que devuelve /nombre (o lo mismo armado con nombre.contornos para el tagline). */
export interface Glifos {
  texto: string
  tratamiento: string | null
  unidades_em: number
  glifos: Glifo[]
  metricas: { alto_mayuscula: number | null; avance: number }
}

export interface SimboloEntrada {
  /** SVG editable grande, negro, como sale de /logo */
  svg: string
  chica: { '16': { svg: string }; '32': { svg: string } }
}

export interface EntradaArmado {
  simbolo: SimboloEntrada
  nombre: Glifos
  tagline: Glifos
  sello: Glifos
  /** Colores de la paleta (#rrggbb) */
  colores: string[]
  /** El nombre de la marca, para el <title> */
  titulo: string
  /** El tope de nodos del logo para svgEditable (330, 1.000 o null; servicio.tope_nodos) */
  topeNodos?: number | null
}

/** Lo que se aplicó en una variante (para la muestra y los tests). f = factor de achique (1 = sin achicar). */
export interface Medidas {
  /** En U; no va en las chicas (su lienzo es la caja del engrosado) */
  alto_simbolo?: number
  nombre?: { f: number; lineas: number }
  tagline?: { f: number }
  sello?: { f: number }
}

export interface VarianteArmada {
  svg: string
  ancho: number
  alto: number
  medidas: Medidas
}

export interface LogoArmado {
  color: string
  fondo: string
  contraste: number
  variantes: Record<Variante, VarianteArmada>
}

/** Matriz afín como la de SVG: x' = a x + c y + e, y' = b x + d y + f. */
export type Matriz = readonly [number, number, number, number, number, number]
/** [x0, y0, x1, y1] */
export type Caja = [number, number, number, number]

const P = PLANTILLAS
const ARGS: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, Z: 0 }
const TOKEN = /[MmLlHhVvCcSsQqTtAaZz]|[-+]?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][-+]?[0-9]+)?/g
const SEPARADORES = /^[ \t\r\n,]*$/
const COLOR = /^#[0-9A-Fa-f]{6}$/
const ESPACIO = /^\s+$/u

// ----- Paths: comandos, transformación afín y caja de tinta. ----- //

/** Los comandos de un d absoluto (M L H V C S Q T Z), con sus números. Otra cosa -> error. */
export function comandosD(d: string): [string, number[]][] {
  contarNodos(d)
  if (!SEPARADORES.test(d.replace(TOKEN, ''))) throw new Error(`caracteres que no son de un d en ${JSON.stringify(d.slice(0, 60))}`)
  const salida: [string, number[]][] = []
  for (const token of d.match(TOKEN) ?? []) {
    if (/^[A-Za-z]$/.test(token)) {
      if (!(token in ARGS)) throw new Error(`comando ${token} no permitido (solo absolutos, sin arcos)`)
      salida.push([token, []])
    } else {
      salida[salida.length - 1][1].push(Number(token))
    }
  }
  if (!salida.length || salida[0][0] !== 'M') throw new Error('el d no empieza con M')
  return salida
}

function punto(m: Matriz, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]
}

/** El d con la matriz aplicada, en el formato del paso 5 (2 decimales). Con rotación o sesgo, H y V pasan a L. */
export function transformarD(d: string, m: Matriz): string {
  const ejes = m[1] === 0 && m[2] === 0
  let cx = 0
  let cy = 0
  let sx = 0
  let sy = 0
  const partes: string[] = []
  for (const [c, nums] of comandosD(d)) {
    if (c === 'Z') {
      partes.push('Z')
      cx = sx
      cy = sy
      continue
    }
    if (c === 'H' || c === 'V') {
      if (ejes) {
        partes.push(c + nums.map((v) => numero(c === 'H' ? m[0] * v + m[4] : m[3] * v + m[5])).join(' '))
        if (c === 'H') cx = nums[nums.length - 1]
        else cy = nums[nums.length - 1]
      } else {
        const pares: string[] = []
        for (const v of nums) {
          if (c === 'H') cx = v
          else cy = v
          pares.push(punto(m, cx, cy).map(numero).join(' '))
        }
        partes.push('L' + pares.join(' '))
      }
      continue
    }
    const pares: string[] = []
    for (let i = 0; i < nums.length; i += 2) pares.push(punto(m, nums[i], nums[i + 1]).map(numero).join(' '))
    partes.push(c + pares.join(' '))
    cx = nums[nums.length - 2]
    cy = nums[nums.length - 1]
    if (c === 'M') {
      sx = nums[0]
      sy = nums[1]
    }
  }
  return partes.join(' ')
}

function extremos(p0: number, p1: number, p2: number, p3: number | null): number[] {
  // Valores del eje en los t de (0, 1) donde la derivada se anula (cúbica si p3 != null, cuadrática si no).
  const ts: number[] = []
  if (p3 === null) {
    const den = p0 - 2 * p1 + p2
    if (den !== 0) ts.push((p0 - p1) / den)
  } else {
    const a = p3 - 3 * p2 + 3 * p1 - p0
    const b = 2 * (p2 - 2 * p1 + p0)
    const c = p1 - p0
    if (Math.abs(a) < 1e-12) {
      if (b !== 0) ts.push(-c / b)
    } else {
      const disc = b * b - 4 * a * c
      if (disc >= 0) {
        const r = Math.sqrt(disc)
        ts.push((-b + r) / (2 * a), (-b - r) / (2 * a))
      }
    }
  }
  return ts.filter((t) => t > 0 && t < 1).map((t) => {
    const u = 1 - t
    return p3 === null ? u * u * p0 + 2 * u * t * p1 + t * t * p2
      : u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3
  })
}

/** Caja de tinta exacta de un d (con los extremos de las curvas, no los puntos de control). */
export function cajaD(d: string): Caja {
  const xs: number[] = []
  const ys: number[] = []
  let cx = 0
  let cy = 0
  let sx = 0
  let sy = 0
  let control: [number, number] | null = null
  let previo = ''
  const agregar = (x: number, y: number) => {
    xs.push(x)
    ys.push(y)
  }
  for (const [c, nums] of comandosD(d)) {
    if (c === 'Z') {
      cx = sx
      cy = sy
      control = null
      previo = c
      continue
    }
    const paso = ARGS[c]
    for (let i = 0; i < nums.length; i += paso) {
      const a = nums.slice(i, i + paso)
      if (c === 'M' || c === 'L' || c === 'H' || c === 'V') {
        const x = c === 'V' ? cx : a[0]
        const y = c === 'H' ? cy : c === 'V' ? a[0] : a[1]
        agregar(x, y)
        if (c === 'M' && i === 0) {
          sx = x
          sy = y
        }
        cx = x
        cy = y
        control = null
      } else if (c === 'C' || c === 'S') {
        const c1: [number, number] = c === 'C' ? [a[0], a[1]]
          : control && (previo === 'C' || previo === 'S') ? [2 * cx - control[0], 2 * cy - control[1]] : [cx, cy]
        const c2: [number, number] = c === 'C' ? [a[2], a[3]] : [a[0], a[1]]
        const fin: [number, number] = c === 'C' ? [a[4], a[5]] : [a[2], a[3]]
        agregar(fin[0], fin[1])
        for (const x of extremos(cx, c1[0], c2[0], fin[0])) agregar(x, cy)
        for (const y of extremos(cy, c1[1], c2[1], fin[1])) agregar(cx, y)
        control = c2
        cx = fin[0]
        cy = fin[1]
      } else {
        const q: [number, number] = c === 'Q' ? [a[0], a[1]]
          : control && (previo === 'Q' || previo === 'T') ? [2 * cx - control[0], 2 * cy - control[1]] : [cx, cy]
        const fin: [number, number] = c === 'Q' ? [a[2], a[3]] : [a[0], a[1]]
        agregar(fin[0], fin[1])
        for (const x of extremos(cx, q[0], fin[0], null)) agregar(x, cy)
        for (const y of extremos(cy, q[1], fin[1], null)) agregar(cx, y)
        control = q
        cx = fin[0]
        cy = fin[1]
      }
      previo = c
    }
  }
  // Los extremos de un eje se calculan aparte del otro: alcanza con min y max de cada lista.
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
}

function union(cajas: Caja[]): Caja {
  if (!cajas.length) throw new Error('no hay tinta')
  return [
    Math.min(...cajas.map((c) => c[0])), Math.min(...cajas.map((c) => c[1])),
    Math.max(...cajas.map((c) => c[2])), Math.max(...cajas.map((c) => c[3])),
  ]
}

// ----- Color (port de luminancia, contraste, mas_oscuro y mas_claro de l0_plantilla.py). ----- //

function lum(hex: string): number {
  const rgb = COLOR.test(hex) ? hexToRgb(hex) : null
  if (!rgb) throw new Error(`color no válido: ${hex}`)
  return luminance(rgb)
}

export function contraste(a: string, b: string): number {
  const [la, lb] = [lum(a), lum(b)].sort((x, y) => y - x)
  return (la + 0.05) / (lb + 0.05)
}

/** Una paleta para elegir el más oscuro y el más claro tiene al menos 2 colores (con 1, reduce() no miraría ni su color). */
function paletaDeDos(colores: string[]): void {
  if (colores.length < 2) throw new Error(`la paleta necesita al menos 2 colores (tiene ${colores.length})`)
}

/** El primero de menor luminancia (como min() de Python). */
export function masOscuro(colores: string[]): string {
  paletaDeDos(colores)
  return colores.reduce((m, c) => (lum(c) < lum(m) ? c : m))
}

/** El primero de mayor luminancia (como max() de Python). */
export function masClaro(colores: string[]): string {
  paletaDeDos(colores)
  return colores.reduce((m, c) => (lum(c) > lum(m) ? c : m))
}

// ----- Plantillas. ----- //

/** La tipografía de cada texto (PROVISIONAL, un solo lugar: textos en logo_plantillas.json). */
export function tipografiaDe(rol: Rol): 'titular' | 'texto' {
  const t = P.textos[rol].tipografia
  if (t !== 'titular' && t !== 'texto') throw new Error(`tipografía desconocida para ${rol}: ${t}`)
  return t
}

function valor(ruta: string): unknown {
  let actual: unknown = P
  for (const k of ruta.split('.')) {
    if (typeof actual !== 'object' || actual === null || !(k in actual)) throw new Error(`regla con {${ruta}}: no está`)
    actual = (actual as Record<string, unknown>)[k]
  }
  if (typeof actual !== 'number') throw new Error(`regla con {${ruta}}: no es un número`)
  return actual
}

export interface Regla {
  texto: string
  fuente: string
  /** true = decisión PROVISIONAL de Claude, corregible */
  claude: boolean
}

const GRUPOS_REGLAS: Record<Variante, GrupoReglas[]> = {
  horizontal: ['comun', 'nombre', 'horizontal'],
  'horizontal-tagline': ['comun', 'nombre', 'horizontal', 'tagline', 'horizontal-tagline'],
  vertical: ['comun', 'nombre', 'vertical'],
  'vertical-tagline': ['comun', 'nombre', 'vertical', 'tagline', 'vertical-tagline'],
  sello: ['comun', 'sello'],
  isotipo: ['comun', 'isotipo'],
  'isotipo-16': ['isotipo-16'],
  'isotipo-32': ['isotipo-32'],
}

export type GrupoReglas = keyof typeof P.reglas

/** Las reglas de un grupo de logo_plantillas.json, con los números del JSON puestos y su fuente. */
export function reglasDeGrupo(grupo: GrupoReglas): Regla[] {
  return P.reglas[grupo].map((r) => {
    const fuente = (P.fuentes as Record<string, string>)[r.fuente]
    if (fuente === undefined) throw new Error(`fuente desconocida: ${r.fuente}`)
    return { texto: r.texto.replace(/\{([a-z_.]+)\}/g, (_, ruta: string) => String(valor(ruta))), fuente, claude: r.fuente === 'claude' }
  })
}

/** Los grupos de reglas que usa cada variante (en orden). */
export function gruposDe(variante: Variante): GrupoReglas[] {
  return GRUPOS_REGLAS[variante]
}

/** Las reglas que usa una variante, con los números del JSON puestos y su fuente (para la muestra). */
export function reglasDe(variante: Variante): Regla[] {
  return GRUPOS_REGLAS[variante].flatMap(reglasDeGrupo)
}

// ----- Entrada. ----- //

interface Simbolo {
  ds: string[]
  caso: Caso
  dhash: string
  textura: string
  caja: Caja
}

function grupos(raiz: Nodo): Nodo[] {
  return raiz.hijos.filter((h) => h.nombre === 'g')
}

function leerSimbolo(svg: string, tamano: 'grande' | 'chico'): { simbolo: Simbolo; raiz: Nodo; paths: Nodo[] } {
  const violaciones = svgEditable(svg, { fill: '#000000' })
  if (violaciones.length) throw new Error(`el símbolo ${tamano} no pasa svgEditable: ${violaciones.join(', ')}`)
  const raiz = leerXml(svg)
  const gs = grupos(raiz)
  if (gs.length !== 1 || gs[0].atributos.get('id') !== 'ah-simbolo') throw new Error('se esperaba el símbolo suelto (solo ah-simbolo)')
  const a = gs[0].atributos
  if (a.get('data-ah-tamano') !== tamano) throw new Error(`se esperaba el símbolo ${tamano}`)
  const ds = gs[0].hijos.map((p) => p.atributos.get('d')!)
  return {
    simbolo: {
      ds, caso: a.get('data-ah-caso') as Caso, dhash: a.get('data-ah-dhash')!, textura: a.get('data-ah-textura')!,
      caja: union(ds.map(cajaD)),
    },
    raiz,
    paths: gs[0].hijos,
  }
}

function chequearGlifos(g: Glifos, rol: Rol): number {
  if (g.unidades_em !== 1000) throw new Error(`${rol}: se esperaban 1000 unidades por em, llegaron ${g.unidades_em}`)
  const alto = g.metricas.alto_mayuscula
  if (alto === null || !(alto > 0)) throw new Error(`${rol}: sin alto de mayúscula`)
  if (!(g.metricas.avance > 0)) throw new Error(`${rol}: avance ${g.metricas.avance} (tiene que ser > 0)`)
  if (!g.glifos.some((x) => x.d !== null)) throw new Error(`${rol}: ningún glifo tiene contorno`)
  if (rol === 'nombre' && !(TRATAMIENTOS as readonly (string | null)[]).includes(g.tratamiento)) {
    throw new Error(`nombre: tratamiento desconocido ${g.tratamiento}`)
  }
  return alto
}

// ----- Armado. ----- //

interface Pieza {
  d: string
  m: Matriz
  glifo?: string
}

interface Linea {
  glifos: Glifo[]
  caja: Caja
}

function linea(glifos: Glifo[]): Linea {
  return { glifos, caja: union(glifos.filter((g) => g.d !== null).map((g) => cajaD(g.d!))) }
}

const ancho = (c: Caja) => c[2] - c[0]

/** Las líneas del nombre y el factor de achique (regla de nombre largo, sección 12). */
export function cortarNombre(g: Glifos, escala: number, anchoMax: number): { lineas: Linea[]; f: number } {
  const una = linea(g.glifos)
  const f1 = Math.min(1, anchoMax / (ancho(una.caja) * escala))
  if (f1 >= P.nombre_largo.achica_hasta) return { lineas: [una], f: f1 }
  let mejor: Linea[] | null = null
  let mejorLargo = Infinity
  for (let i = 0; i < g.glifos.length; i += 1) {
    const x = g.glifos[i]
    if (x.d !== null || !ESPACIO.test(x.texto)) continue
    const izq = g.glifos.slice(0, i)
    const der = g.glifos.slice(i + 1)
    if (!izq.some((y) => y.d !== null) || !der.some((y) => y.d !== null)) continue
    const lineas = [linea(izq), linea(der)]
    const largo = Math.max(...lineas.map((l) => ancho(l.caja)))
    if (largo < mejorLargo) {
      mejor = lineas
      mejorLargo = largo
    }
  }
  if (mejor === null) return { lineas: [una], f: f1 }
  return { lineas: mejor, f: Math.min(1, anchoMax / (mejorLargo * escala)) }
}

function escalarEn(l: Linea, s: number, x: number, base: number, alinear: 'izquierda' | 'centro'): Pieza[] {
  const tx = alinear === 'izquierda' ? x - l.caja[0] * s : x - ((l.caja[0] + l.caja[2]) / 2) * s
  return l.glifos.filter((g) => g.d !== null).map((g) => ({ d: g.d!, m: [s, 0, 0, s, tx, base] as Matriz, glifo: g.texto }))
}

interface Plano {
  simbolo: Pieza[]
  nombre: Pieza[]
  tagline: Pieza[]
  sello: Pieza[]
  extra: Caja[]
  medidas: Medidas
}

function simboloEn(s: Simbolo, alto: number, x: number, y: number, alinear: 'izquierda' | 'centro'): { piezas: Pieza[]; caja: Caja } {
  const k = alto / (s.caja[3] - s.caja[1])
  const w = (s.caja[2] - s.caja[0]) * k
  const x0 = alinear === 'izquierda' ? x : x - w / 2
  const m: Matriz = [k, 0, 0, k, x0 - s.caja[0] * k, y - s.caja[1] * k]
  return { piezas: s.ds.map((d) => ({ d, m })), caja: [x0, y, x0 + w, y + alto] }
}

/** El tagline con el borde de arriba de su tinta a `sep` del borde de abajo de la tinta del nombre (de tinta a tinta). */
function tagline(t: Glifos, capNominal: number, anchoMax: number, x: number, tintaAbajoNombre: number, sep: number,
  alinear: 'izquierda' | 'centro'): { piezas: Pieza[]; f: number } {
  const alto = t.metricas.alto_mayuscula!
  const s0 = capNominal / alto
  const l = linea(t.glifos)
  const f = Math.min(1, anchoMax / (ancho(l.caja) * s0))
  const base = tintaAbajoNombre + sep - l.caja[1] * s0 * f
  return { piezas: escalarEn(l, s0 * f, x, base, alinear), f }
}

function horizontal(e: EntradaArmado, s: Simbolo, conTagline: boolean): Plano {
  const U = P.unidad_px
  const h = P.horizontal
  const sim = simboloEn(s, h.alto_simbolo * U, 0, 0, 'izquierda')
  const cap = h.alto_mayuscula * U
  const anchoMax = P.nombre_largo.ancho_max.horizontal * U
  const s0 = cap / e.nombre.metricas.alto_mayuscula!
  const { lineas, f } = cortarNombre(e.nombre, s0, anchoMax)
  const capF = cap * f
  const paso = P.nombre_largo.interlineado_mayuscula * capF
  const n = lineas.length
  const ancho_ = s.caso === 'ancho'
  const base0 = ancho_ ? sim.caja[3] - (n - 1) * paso
    : (sim.caja[1] + sim.caja[3]) / 2 + (capF - (n - 1) * paso) / 2
  const x = sim.caja[2] + (ancho_ ? h.separacion_ancho : h.separacion) * U
  const nombre = lineas.flatMap((l, i) => escalarEn(l, s0 * f, x, base0 + i * paso, 'izquierda'))
  const plano: Plano = { simbolo: sim.piezas, nombre, tagline: [], sello: [], extra: [],
    medidas: { alto_simbolo: h.alto_simbolo, nombre: { f, lineas: n } } }
  if (conTagline) {
    const tintaAbajo = base0 + (n - 1) * paso + lineas[n - 1].caja[3] * s0 * f
    const t = tagline(e.tagline, h.tagline_proporcion * cap, anchoMax, x, tintaAbajo, h.tagline_separacion * U, 'izquierda')
    plano.tagline = t.piezas
    plano.medidas.tagline = { f: t.f }
  }
  return plano
}

function vertical(e: EntradaArmado, s: Simbolo, conTagline: boolean): Plano {
  const U = P.unidad_px
  const v = P.vertical
  const altoSimbolo = s.caso === 'alto' ? v.alto_simbolo_alto : v.alto_simbolo
  const sim = simboloEn(s, altoSimbolo * U, 0, 0, 'centro')
  const cap = v.alto_mayuscula * U
  const anchoMax = P.nombre_largo.ancho_max.vertical * U
  const s0 = cap / e.nombre.metricas.alto_mayuscula!
  const { lineas, f } = cortarNombre(e.nombre, s0, anchoMax)
  const capF = cap * f
  const paso = P.nombre_largo.interlineado_mayuscula * capF
  // De tinta a tinta: el borde de arriba de la tinta de la primera línea (con acentos y virgulillas) a `separacion` del
  // borde de abajo de la tinta del símbolo.
  const base0 = sim.caja[3] + v.separacion * U - lineas[0].caja[1] * s0 * f
  const nombre = lineas.flatMap((l, i) => escalarEn(l, s0 * f, 0, base0 + i * paso, 'centro'))
  const plano: Plano = { simbolo: sim.piezas, nombre, tagline: [], sello: [], extra: [],
    medidas: { alto_simbolo: altoSimbolo, nombre: { f, lineas: lineas.length } } }
  if (conTagline) {
    const ultima = lineas[lineas.length - 1]
    const tintaAbajo = base0 + (lineas.length - 1) * paso + ultima.caja[3] * s0 * f
    const t = tagline(e.tagline, v.tagline_proporcion * cap, anchoMax, 0, tintaAbajo, v.tagline_separacion * U, 'centro')
    plano.tagline = t.piezas
    plano.medidas.tagline = { f: t.f }
  }
  return plano
}

function sello(e: EntradaArmado, s: Simbolo): Plano {
  const U = P.unidad_px
  const c = P.sello
  const R = (c.diametro / 2) * U
  const w = s.caja[2] - s.caja[0]
  const hS = s.caja[3] - s.caja[1]
  const k = (c.circulo_interno * U) / Math.hypot(w, hS)
  const mS: Matriz = [k, 0, 0, k, -((s.caja[0] + s.caja[2]) / 2) * k, -((s.caja[1] + s.caja[3]) / 2) * k]
  const h0 = c.alto_mayuscula * U
  let esc = h0 / e.sello.metricas.alto_mayuscula!
  let largo = e.sello.metricas.avance * esc
  const arcoMax = (c.arco_max_grados * Math.PI) / 180
  // Con f = 1 la línea de base va en radio_base. Si el texto no entra en el arco, se achica y la mayúscula achicada sigue
  // centrada en la banda: r = centro - h f / 2, con centro = radio_base + alto_mayuscula / 2. Como f y r dependen uno del otro
  // (el arco es largo f / r), se resuelve en forma cerrada: f = arco centro / (largo + arco h / 2).
  const centro = c.radio_base * U + h0 / 2
  let r = c.radio_base * U
  let f = 1
  if (largo / r > arcoMax) {
    f = (arcoMax * centro) / (largo + (arcoMax * h0) / 2)
    r = centro - (h0 * f) / 2
  }
  esc *= f
  largo *= f
  const piezas: Pieza[] = e.sello.glifos.filter((g) => g.d !== null).map((g) => {
    const centro = (g.x + g.avance / 2) * esc
    const t = (centro - largo / 2) / r
    const [cos, sin] = [Math.cos(t), Math.sin(t)]
    // Un punto (X, Y) de la línea (Y hacia abajo, base en 0) va a C + (r - Y) n + (X - centro) t, con n = (sin, -cos)
    // hacia afuera y t = (cos, sin) en sentido horario: rotación más traslación, exacta sobre los puntos de control.
    return { d: g.d!, glifo: g.texto, m: [esc * cos, esc * sin, -esc * sin, esc * cos, -centro * cos + r * sin, -centro * sin - r * cos] }
  })
  return { simbolo: s.ds.map((d) => ({ d, m: mS })), nombre: [], tagline: [], sello: piezas, extra: [[-R, -R, R, R]],
    medidas: { alto_simbolo: (hS * k) / U, sello: { f } } }
}

function isotipo(s: Simbolo): Plano {
  const sim = simboloEn(s, P.isotipo.alto_simbolo * P.unidad_px, 0, 0, 'izquierda')
  return { simbolo: sim.piezas, nombre: [], tagline: [], sello: [], extra: [], medidas: { alto_simbolo: P.isotipo.alto_simbolo } }
}

function atributo(t: string): string {
  return t.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}

function textoXml(t: string): string {
  return t.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

function escribir(variante: Variante, plano: Plano, s: Simbolo, e: EntradaArmado, color: string): VarianteArmada {
  const todas = [...plano.simbolo, ...plano.nombre, ...plano.tagline, ...plano.sello]
  const caja = union([...todas.map((p) => cajaD(transformarD(p.d, p.m))), ...plano.extra])
  const aire = P.aire * P.unidad_px
  const dx = aire - caja[0]
  const dy = aire - caja[1]
  const W = numero(caja[2] - caja[0] + 2 * aire)
  const H = numero(caja[3] - caja[1] + 2 * aire)
  const final = (p: Pieza) => transformarD(p.d, [p.m[0], p.m[1], p.m[2], p.m[3], p.m[4] + dx, p.m[5] + dy])
  const id = (g: string, k: number) => `${g}-${String(k + 1).padStart(2, '0')}`
  const lineas = [
    `<svg xmlns="${SVG_NS}" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" data-ah-version="${VERSION}" ` +
      `data-ah-variante="${variante}">`,
    `  <title>${textoXml(e.titulo)}</title>`,
    `  <g id="ah-simbolo" data-ah-caso="${s.caso}" data-ah-dhash="${s.dhash}" data-ah-textura="${s.textura}" ` +
      'data-ah-tamano="grande">',
    ...plano.simbolo.map((p, k) => `    <path id="${id('ah-simbolo', k)}" d="${final(p)}" fill="${color}" fill-rule="evenodd"/>`),
    '  </g>',
  ]
  const grupo = (gid: string, piezas: Pieza[], abre: string, glifo: boolean) => {
    if (!piezas.length) return
    lineas.push(abre)
    piezas.forEach((p, k) => {
      const g = glifo ? ` data-ah-glifo="${atributo(p.glifo!)}"` : ''
      lineas.push(`    <path id="${id(gid, k)}"${g} d="${final(p)}" fill="${color}" fill-rule="nonzero"/>`)
    })
    lineas.push('  </g>')
  }
  grupo('ah-nombre', plano.nombre, `  <g id="ah-nombre" data-ah-tratamiento="${e.nombre.tratamiento}">`, true)
  grupo('ah-tagline', plano.tagline, '  <g id="ah-tagline">', false)
  grupo('ah-sello', plano.sello, '  <g id="ah-sello">', true)
  lineas.push('</svg>')
  return { svg: lineas.join('\n') + '\n', ancho: Number(W), alto: Number(H), medidas: plano.medidas }
}

function chica(svg: string, lado: string, e: EntradaArmado, color: string, grande: Simbolo): VarianteArmada {
  const { simbolo: s, raiz, paths } = leerSimbolo(svg, 'chico')
  if (s.dhash !== grande.dhash || s.caso !== grande.caso || s.textura !== grande.textura) {
    throw new Error(`la chica de ${lado} no es del mismo símbolo que la grande (dhash, caso o textura distintos)`)
  }
  const vb = raiz.atributos.get('viewBox')!.split(' ')
  const w = raiz.atributos.get('width')!
  const h = raiz.atributos.get('height')!
  if (Math.max(Number(w), Number(h)) !== Number(lado)) throw new Error(`la chica de ${lado} mide ${w}x${h}`)
  const trazos = new Set(paths.map((p) => p.atributos.get('stroke-width') ?? null))
  if (trazos.size !== 1) throw new Error(`la chica de ${lado} tiene trazos distintos`)
  const trazo = [...trazos][0]
  const out = armar(vb[2], vb[3], s.ds, {
    caso: s.caso, dhash: s.dhash, textura: s.textura, color, tamano: 'chico', variante: 'isotipo', titulo: e.titulo,
    trazo, width: w, height: h,
  })
  return { svg: out, ancho: Number(w), alto: Number(h), medidas: {} }
}

/** La chica sale de chica.lados del JSON y va sin aire: con aire distinto de 0 no se sabe armar (el aire achicaría el trazo). */
export function chequearChica(c: { lados: readonly number[]; aire: number }): void {
  if (c.aire !== 0) throw new Error(`chica.aire = ${c.aire}: la chica con aire no está implementada (va sin aire)`)
  if (!c.lados.length) throw new Error('chica.lados está vacío')
}

/**
 * Los círculos del sello son una sola clave del JSON (`circulos_sello`, PROVISIONAL: lo decide Nacho). Hoy el sello va sin
 * círculos dibujados ("ninguno"); otro valor no se sabe armar y es un error, no se dibuja a medias (plan_W6.md, sección 13).
 */
export function chequearCirculosSello(circulos: unknown): void {
  if (circulos !== 'ninguno') {
    throw new Error(`circulos_sello = ${JSON.stringify(circulos)}: los círculos del sello no están implementados (solo "ninguno")`)
  }
}

/** Las 8 variantes del logo con el color de la paleta. Toda salida pasa svgEditable, o lanza un error. */
export function armarLogo(e: EntradaArmado): LogoArmado {
  if (!Array.isArray(e.colores) || e.colores.length < 2) throw new Error('la paleta necesita al menos 2 colores')
  const color = masOscuro(e.colores).toLowerCase()
  const fondo = masClaro(e.colores).toLowerCase()
  const { simbolo: s } = leerSimbolo(e.simbolo.svg, 'grande')
  if (!(CASOS as readonly string[]).includes(s.caso)) throw new Error(`caso desconocido: ${s.caso}`)
  chequearGlifos(e.nombre, 'nombre')
  chequearGlifos(e.tagline, 'tagline')
  chequearGlifos(e.sello, 'sello')
  chequearChica(P.chica)
  chequearCirculosSello((P as { circulos_sello?: unknown }).circulos_sello)
  const chicas: Record<string, VarianteArmada> = {}
  for (const lado of P.chica.lados.map(String)) {
    const entrada = (e.simbolo.chica as Record<string, { svg: string } | undefined>)[lado]
    if (!entrada) throw new Error(`no hay chica de ${lado} px en el símbolo`)
    chicas[`isotipo-${lado}`] = chica(entrada.svg, lado, e, color, s)
  }
  const variantes = {
    horizontal: escribir('horizontal', horizontal(e, s, false), s, e, color),
    'horizontal-tagline': escribir('horizontal-tagline', horizontal(e, s, true), s, e, color),
    vertical: escribir('vertical', vertical(e, s, false), s, e, color),
    'vertical-tagline': escribir('vertical-tagline', vertical(e, s, true), s, e, color),
    sello: escribir('sello', sello(e, s), s, e, color),
    isotipo: escribir('isotipo', isotipo(s), s, e, color),
    ...chicas,
  } as Record<Variante, VarianteArmada>
  const claves = Object.keys(variantes).sort().join()
  if (claves !== [...VARIANTES].sort().join()) throw new Error(`las variantes armadas son ${claves}, no las ${VARIANTES.length} esperadas`)
  for (const v of VARIANTES) {
    const violaciones = svgEditable(variantes[v].svg, { fill: color, topeNodos: e.topeNodos ?? null })
    if (violaciones.length) throw new Error(`la variante ${v} no pasa svgEditable: ${violaciones.join(', ')}`)
  }
  return { color, fondo, contraste: contraste(color, fondo), variantes }
}
