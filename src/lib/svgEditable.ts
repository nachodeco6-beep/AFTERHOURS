// W6, paso 5: SVG limpio para el editor de W7 (plan de W6, sección 10). Port 1:1 de
// modal-logo/afterhours_logo/editable.py: mismo lector XML estricto, misma lista blanca, mismos códigos y mismo formato
// de números, para que Python y TS den el mismo SVG byte a byte y el mismo veredicto. Los dos leen el mismo fixture
// (modal-logo/tests/fixtures/svg_editable.json) y la paridad sobre L0 está en tests/svgEditable.l0.test.ts.
//
//   normalizarSimbolo(svgVtracer, { caso, dhash, textura })  -> SVG editable del símbolo suelto
//   svgEditable(svg, { fill, topeNodos })                    -> violaciones (vacía = editable)
//
// Números: 2 decimales, mitad lejos del cero sobre el valor binario exacto (toFixed(2)), sin ceros al final y sin -0.

export const SVG_NS = 'http://www.w3.org/2000/svg'
export const VERSION = '1'
export const VARIANTE_SIMBOLO = 'simbolo'
export const CASOS = ['cuadrado', 'ancho', 'alto'] as const
export const TEXTURAS = ['clean', 'rough'] as const // D28.11 (Nacho, 25/11)
export const TAMANOS = ['grande', 'chico'] as const
export const TRATAMIENTOS = [
  'mayusculas-ajustado', 'mayusculas-normal', 'mayusculas-amplio', 'minusculas-ajustado',
  'minusculas-normal', 'titulo-ajustado', 'titulo-normal',
] as const
export const GRUPOS = ['ah-simbolo', 'ah-nombre', 'ah-tagline', 'ah-sello'] as const

export type Caso = (typeof CASOS)[number]
export type Textura = (typeof TEXTURAS)[number]
export type Tamano = (typeof TAMANOS)[number]

const COMANDOS = 'MLHVCSQTZ'
const TRAZO = ['stroke', 'stroke-width', 'stroke-linejoin', 'stroke-linecap']
const ARGS_POR_COMANDO: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 }

const ATRIBUTOS_SVG = ['xmlns', 'viewBox', 'width', 'height', 'data-ah-version', 'data-ah-variante']
const ATRIBUTOS_GRUPO: Record<string, string[]> = {
  'ah-simbolo': ['id', 'data-ah-caso', 'data-ah-dhash', 'data-ah-textura', 'data-ah-tamano'],
  'ah-nombre': ['id', 'data-ah-tratamiento'],
  'ah-tagline': ['id'],
  'ah-sello': ['id'],
}
const ATRIBUTOS_PATH = ['id', 'd', 'fill', 'fill-rule']
const GLIFO_EN = ['ah-nombre', 'ah-sello']

const WS = ' \t\r\n'
const NOMBRE = /[A-Za-z_][A-Za-z0-9_.:-]*/y
const DECLARACION = /<\?xml[ \t\r\n][^<>?]*\?>/y
const ENTIDAD = /&(?:(amp|lt|gt|quot|apos)|#([0-9]{1,7})|#x([0-9a-fA-F]{1,6}));/y
const ENTIDADES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
const NUM = /^-?[0-9]+(?:\.[0-9]{1,2})?$/
const POSITIVO = /^[0-9]+(?:\.[0-9]{1,2})?$/
const VIEWBOX = /^0 0 ([0-9]+(?:\.[0-9]{1,2})?) ([0-9]+(?:\.[0-9]{1,2})?)$/
const VARIANTE = /^[a-z-]+$/
const DHASH = /^[0-9a-f]{16}$/
const COLOR = /^#[0-9a-f]{6}$/
const COLOR_ENTRADA = /^#[0-9A-Fa-f]{6}$/
const TOKEN_D = /[A-Za-z]|[^A-Za-z \t\r\n,]+/g
const SOLO_SEPARADORES = /^[ \t\r\n,]*$/
const TRADUCIR = /^-?[0-9]+(?:\.[0-9]+)?$/
// procesar.TOKEN de modal-logo: comandos o números (con signo, punto y exponente).
const TOKEN = /[MmLlHhVvCcSsQqTtAaZz]|[-+]?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][-+]?[0-9]+)?/g

const VTRACER = new RegExp(
  '^<\\?xml version="1\\.0" encoding="UTF-8"\\?>[ \\t\\r\\n]*' +
    '(?:<!-- Generator: visioncortex VTracer [0-9.]+ -->[ \\t\\r\\n]*)?' +
    '<svg version="1\\.1" xmlns="http://www\\.w3\\.org/2000/svg" width="([0-9]+)" height="([0-9]+)">[ \\t\\r\\n]*' +
    '((?:<path d="[^"]*" fill="#[0-9A-Fa-f]{6}"(?: transform="translate\\([^)"]*\\)")?/>[ \\t\\r\\n]*)*)' +
    '</svg>[ \\t\\r\\n]*$',
)
const PATH_VTRACER = /<path d="([^"]*)" fill="(#[0-9A-Fa-f]{6})"(?: transform="translate\(([^,)"]*),([^)"]*)\)")?\/>/g

// ----- Números y d. ----- //
export function numero(v: number): string {
  if (!Number.isFinite(v)) throw new Error(`número no finito: ${v}`)
  let texto = v.toFixed(2)
  if (texto.includes('.')) texto = texto.replace(/0+$/, '').replace(/\.$/, '')
  return texto === '-0' ? '0' : texto
}

function esLetra(token: string): boolean {
  return token.length === 1 && ((token >= 'A' && token <= 'Z') || (token >= 'a' && token <= 'z'))
}

/** Nodos de un d (como procesar.contar_nodos): cada grupo de argumentos de un comando es un nodo; Z no cuenta. */
export function contarNodos(d: string): number {
  const tokens = d.match(TOKEN) ?? []
  let nodos = 0
  let comando: string | null = null
  let args = 0
  const cerrar = (): number => {
    if (comando === null) return 0
    const n = ARGS_POR_COMANDO[comando.toUpperCase()]
    if (n === 0) {
      if (args) throw new Error(`Z con argumentos en ${JSON.stringify(d.slice(0, 60))}`)
      return 0
    }
    if (args === 0 || args % n) throw new Error(`${comando} con ${args} argumentos en ${JSON.stringify(d.slice(0, 60))}`)
    return args / n
  }
  for (const token of tokens) {
    if (esLetra(token)) {
      nodos += cerrar()
      comando = token
      args = 0
    } else {
      if (comando === null) throw new Error(`número antes del primer comando en ${JSON.stringify(d.slice(0, 60))}`)
      args += 1
    }
  }
  return nodos + cerrar()
}

/** El d con dx sumado a las x y dy a las y, en el formato del paso 5. Solo absolutos M L H V C S Q T Z. */
export function moverD(d: string, dx: number, dy: number): string {
  contarNodos(d)
  if (!SOLO_SEPARADORES.test(d.replace(TOKEN, ''))) {
    throw new Error(`caracteres que no son de un d en ${JSON.stringify(d.slice(0, 60))}`)
  }
  const comandos: [string, string[]][] = []
  let actual: [string, string[]] | null = null
  let i = 0
  for (const token of d.match(TOKEN) ?? []) {
    if (esLetra(token)) {
      if (!COMANDOS.includes(token)) {
        throw new Error(`comando ${token} no permitido (solo absolutos, sin arcos) en ${JSON.stringify(d.slice(0, 60))}`)
      }
      actual = [token, []]
      comandos.push(actual)
      i = 0
      continue
    }
    const c = actual![0]
    let suma: number
    if ('MLCSQT'.includes(c)) suma = i % 2 === 0 ? dx : dy
    else if (c === 'H') suma = dx
    else suma = dy
    actual![1].push(numero(Number(token) + suma))
    i += 1
  }
  return comandos.map(([c, nums]) => c + nums.join(' ')).join(' ')
}

/** Nodos de un d en el formato estricto del chequeo, o null si no lo cumple. */
export function nodosD(d: string): number | null {
  if (!SOLO_SEPARADORES.test(d.replace(TOKEN_D, ''))) return null
  const tokens = d.match(TOKEN_D) ?? []
  if (!tokens.length || tokens[0] !== 'M') return null
  let nodos = 0
  let comando: string | null = null
  let args = 0
  for (const token of [...tokens, 'Z']) {
    if (!esLetra(token)) {
      if (!NUM.test(token)) return null
      args += 1
      continue
    }
    if (!COMANDOS.includes(token)) return null
    if (comando !== null) {
      const n = ARGS_POR_COMANDO[comando]
      if (n === 0) {
        if (args) return null
      } else if (args === 0 || args % n) {
        return null
      } else {
        nodos += args / n
      }
    }
    comando = token
    args = 0
  }
  return nodos
}

// ----- Armado. ----- //
function texto(t: string): string {
  return t.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

export interface OpcionesArmar {
  caso: string
  dhash: string
  textura: string
  color: string
  tamano?: string
  variante?: string
  titulo?: string | null
  trazo?: string | null
  width?: string | null
  height?: string | null
}

export function armar(ancho: string, alto: string, ds: string[], o: OpcionesArmar): string {
  const tamano = o.tamano ?? 'grande'
  const variante = o.variante ?? VARIANTE_SIMBOLO
  if (!(CASOS as readonly string[]).includes(o.caso)) throw new Error(`caso desconocido: ${o.caso}`)
  if (typeof o.dhash !== 'string' || !DHASH.test(o.dhash)) throw new Error(`dhash inválido: ${o.dhash}`)
  if (!(TEXTURAS as readonly string[]).includes(o.textura)) {
    throw new Error(`textura desconocida: ${o.textura} (se esperaba una de ${TEXTURAS.join(', ')})`)
  }
  if (!(TAMANOS as readonly string[]).includes(tamano)) throw new Error(`tamaño desconocido: ${tamano}`)
  if (typeof o.color !== 'string' || !COLOR_ENTRADA.test(o.color)) throw new Error(`color inválido: ${o.color}`)
  const color = o.color.toLowerCase()
  const lineas = [
    `<svg xmlns="${SVG_NS}" viewBox="0 0 ${ancho} ${alto}" width="${o.width || ancho}" ` +
      `height="${o.height || alto}" data-ah-version="${VERSION}" data-ah-variante="${variante}">`,
  ]
  if (o.titulo != null) lineas.push(`  <title>${texto(o.titulo)}</title>`)
  lineas.push(
    `  <g id="ah-simbolo" data-ah-caso="${o.caso}" data-ah-dhash="${o.dhash}" data-ah-textura="${o.textura}" ` +
      `data-ah-tamano="${tamano}">`,
  )
  const extra = o.trazo == null
    ? ''
    : ` stroke="${color}" stroke-width="${o.trazo}" stroke-linejoin="round" stroke-linecap="round"`
  ds.forEach((d, k) => {
    lineas.push(`    <path id="ah-simbolo-${String(k + 1).padStart(2, '0')}" d="${d}" fill="${color}" fill-rule="evenodd"${extra}/>`)
  })
  lineas.push('  </g>', '</svg>')
  return lineas.join('\n') + '\n'
}

export interface PathVtracer {
  d: string
  fill: string
  tx: number
  ty: number
}

export function leerVtracer(svg: string): { ancho: number; alto: number; paths: PathVtracer[] } {
  const m = VTRACER.exec(svg)
  if (!m) throw new Error('no es la salida de vtracer esperada (declaración, cabecera y paths con d, fill y translate)')
  const paths: PathVtracer[] = []
  for (const p of m[3].matchAll(PATH_VTRACER)) {
    let tx = p[3]
    let ty = p[4]
    if (tx === undefined) tx = ty = '0'
    if (!(TRADUCIR.test(tx) && TRADUCIR.test(ty))) throw new Error(`translate inválido: (${tx},${ty})`)
    paths.push({ d: p[1], fill: p[2], tx: Number(tx), ty: Number(ty) })
  }
  return { ancho: Number(m[1]), alto: Number(m[2]), paths }
}

export interface OpcionesNormalizar {
  caso: string
  dhash: string
  textura: string
  color?: string
  titulo?: string | null
}

/** El SVG editable del símbolo a partir de la salida de vtracer. `textura` es obligatoria (D28.11). */
export function normalizarSimbolo(svgVtracer: string, o: OpcionesNormalizar): string {
  const { ancho, alto, paths } = leerVtracer(svgVtracer)
  if (!paths.length) throw new Error('el SVG de vtracer no tiene paths')
  const ds = paths.map((p) => {
    if (p.fill.toLowerCase() !== '#000000') {
      throw new Error(`fill ${p.fill} en la salida de vtracer (se esperaba #000000, modo binario)`)
    }
    return moverD(p.d, p.tx, p.ty)
  })
  return armar(numero(ancho), numero(alto), ds, {
    caso: o.caso, dhash: o.dhash, textura: o.textura, color: o.color ?? '#000000', titulo: o.titulo ?? null,
  })
}

// ----- Lector XML estricto. ----- //
class ErrorXml extends Error {}

// Char de XML 1.0: #x9 | #xA | #xD | [#x20-#xD7FF] | [#xE000-#xFFFD] | [#x10000-#x10FFFF]. Lo demás (\x00-\x08, \x0B, \x0C,
// \x0E-\x1F, sustitutos sueltos, \uFFFE y \uFFFF) no puede estar en un documento, ni escrito ni como referencia numérica.
// Mismo chequeo que modal-logo/afterhours_logo/editable.py (casos en modal-logo/tests/fixtures/svg_editable.json).
const ILEGAL_XML = /[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u
const esCharXml = (cp: number) =>
  cp === 9 || cp === 10 || cp === 13 || (cp >= 0x20 && cp <= 0xd7ff) || (cp >= 0xe000 && cp <= 0xfffd) || (cp >= 0x10000 && cp <= 0x10ffff)

export interface Nodo {
  nombre: string
  atributos: Map<string, string>
  hijos: Nodo[]
  texto: string
}

function en(re: RegExp, t: string, i: number): RegExpExecArray | null {
  re.lastIndex = i
  return re.exec(t)
}

function decodificar(t: string): string {
  const partes: string[] = []
  let i = 0
  for (;;) {
    const j = t.indexOf('&', i)
    if (j < 0) {
      partes.push(t.slice(i))
      return partes.join('')
    }
    partes.push(t.slice(i, j))
    const m = en(ENTIDAD, t, j)
    if (!m) throw new ErrorXml('entidad no permitida')
    if (m[1]) {
      partes.push(ENTIDADES[m[1]])
    } else {
      const cp = m[2] ? parseInt(m[2], 10) : parseInt(m[3], 16)
      if (!esCharXml(cp)) throw new ErrorXml('caracter numérico inválido')
      partes.push(String.fromCodePoint(cp))
    }
    i = j + m[0].length
  }
}

function saltar(t: string, i: number): number {
  while (i < t.length && WS.includes(t[i])) i += 1
  return i
}

function elemento(t: string, i: number): [Nodo, number] {
  if (!t.startsWith('<', i)) throw new ErrorXml('se esperaba un elemento')
  let m = en(NOMBRE, t, i + 1)
  if (!m) throw new ErrorXml('nombre de elemento inválido')
  const nombre = m[0]
  i = i + 1 + nombre.length
  const atributos = new Map<string, string>()
  for (;;) {
    const j = saltar(t, i)
    if (t.startsWith('/>', j)) return [{ nombre, atributos, hijos: [], texto: '' }, j + 2]
    if (t.startsWith('>', j)) {
      i = j + 1
      break
    }
    if (j === i) throw new ErrorXml('falta espacio antes de un atributo')
    m = en(NOMBRE, t, j)
    if (!m) throw new ErrorXml('nombre de atributo inválido')
    const clave = m[0]
    let k = saltar(t, j + clave.length)
    if (!t.startsWith('=', k)) throw new ErrorXml('atributo sin =')
    k = saltar(t, k + 1)
    if (k >= t.length || !`"'`.includes(t[k])) throw new ErrorXml('atributo sin comillas')
    const fin = t.indexOf(t[k], k + 1)
    if (fin < 0) throw new ErrorXml('atributo sin cerrar')
    const valor = t.slice(k + 1, fin)
    if (valor.includes('<')) throw new ErrorXml('< en un atributo')
    if (atributos.has(clave)) throw new ErrorXml('atributo repetido')
    atributos.set(clave, decodificar(valor))
    i = fin + 1
  }
  const hijos: Nodo[] = []
  const textos: string[] = []
  for (;;) {
    const j = t.indexOf('<', i)
    if (j < 0) throw new ErrorXml('elemento sin cerrar')
    textos.push(decodificar(t.slice(i, j)))
    if (t.startsWith('</', j)) {
      m = en(NOMBRE, t, j + 2)
      if (!m || m[0] !== nombre) throw new ErrorXml('cierre que no corresponde')
      const k = saltar(t, j + 2 + m[0].length)
      if (!t.startsWith('>', k)) throw new ErrorXml('cierre mal formado')
      return [{ nombre, atributos, hijos, texto: textos.join('') }, k + 1]
    }
    if (t.startsWith('<!', j) || t.startsWith('<?', j)) throw new ErrorXml('comentario, DOCTYPE, CDATA o instrucción')
    const [hijo, siguiente] = elemento(t, j)
    hijos.push(hijo)
    i = siguiente
  }
}

export function leerXml(t: string): Nodo {
  if (ILEGAL_XML.test(t)) throw new ErrorXml('caracter que XML 1.0 no admite')
  let i = 0
  const m = en(DECLARACION, t, 0)
  if (m) i = m[0].length
  i = saltar(t, i)
  const [raiz, fin] = elemento(t, i)
  if (saltar(t, fin) !== t.length) throw new ErrorXml('algo después de la raíz')
  return raiz
}

// ----- Chequeo. ----- //
function soloEspacios(t: string): boolean {
  for (const c of t) if (!WS.includes(c)) return false
  return true
}

function tamanoCoherente(vw: number, vh: number, w: number, h: number): boolean {
  if (vw >= vh) return Math.abs(h - vh * (w / vw)) <= 0.5
  return Math.abs(w - vw * (h / vh)) <= 0.5
}

function etiquetaPath(grupo: string, k: number): string {
  return `${grupo}-${String(k).padStart(2, '0')}`
}

function chequearPath(
  p: Nodo, grupo: string | undefined, etiqueta: string, tamano: string | undefined, v: Set<string>,
  fill: string | null, nodosSimbolo: { n: number },
): void {
  const a = p.atributos
  const permitidos = new Set(ATRIBUTOS_PATH)
  if (grupo !== undefined && GLIFO_EN.includes(grupo)) permitidos.add('data-ah-glifo')
  if (grupo === 'ah-simbolo') for (const k of TRAZO) permitidos.add(k)
  for (const clave of a.keys()) if (!permitidos.has(clave)) v.add(`atributo:path@${clave}`)
  for (const hijo of p.hijos) v.add(`anidado:${hijo.nombre}`)
  if (!soloEspacios(p.texto)) v.add('xml')
  if (a.get('id') !== etiqueta) v.add(`id_path:${etiqueta}`)
  const color = a.get('fill')
  if (color === undefined || !COLOR.test(color)) v.add(`fill:${etiqueta}`)
  else if (fill !== null && color !== fill.toLowerCase()) v.add(`fill_esperado:${etiqueta}`)
  const regla = a.get('fill-rule')
  if (grupo === 'ah-simbolo') {
    if (regla !== 'evenodd') v.add(`fill_rule:${etiqueta}`)
  } else if (regla !== undefined && regla !== 'evenodd' && regla !== 'nonzero') {
    v.add(`fill_rule:${etiqueta}`)
  }
  if (grupo === 'ah-simbolo') {
    const presentes = TRAZO.filter((k) => a.has(k))
    if (presentes.length) {
      if (tamano !== 'chico' || presentes.length !== TRAZO.length) {
        v.add(`trazo:${etiqueta}`)
      } else {
        const ancho = a.get('stroke-width')!
        if (a.get('stroke') !== color || !POSITIVO.test(ancho) || Number(ancho) <= 0 ||
            a.get('stroke-linejoin') !== 'round' || a.get('stroke-linecap') !== 'round') {
          v.add(`trazo:${etiqueta}`)
        }
      }
    }
  }
  const n = nodosD(a.get('d') ?? '')
  if (n === null) v.add(`d:${etiqueta}`)
  else if (grupo === 'ah-simbolo') nodosSimbolo.n += n
}

function chequearGrupo(
  g: Nodo, v: Set<string>, fill: string | null, ids: string[], nodosSimbolo: { n: number },
  vistos: Set<string | undefined>,
): number {
  const a = g.atributos
  const grupo = a.get('id')
  const etiquetaGrupo = grupo ?? '?'
  if (grupo === undefined || !(GRUPOS as readonly string[]).includes(grupo) || vistos.has(grupo)) {
    v.add(`grupo:${etiquetaGrupo}`)
  }
  vistos.add(grupo)
  let tamano: string | undefined
  if (grupo !== undefined && Object.hasOwn(ATRIBUTOS_GRUPO, grupo)) {
    for (const clave of a.keys()) if (!ATRIBUTOS_GRUPO[grupo].includes(clave)) v.add(`atributo:g@${clave}`)
    if (grupo === 'ah-simbolo') {
      tamano = a.get('data-ah-tamano')
      const dh = a.get('data-ah-dhash')
      if (!(CASOS as readonly (string | undefined)[]).includes(a.get('data-ah-caso')) || dh === undefined ||
          !DHASH.test(dh) || !(TEXTURAS as readonly (string | undefined)[]).includes(a.get('data-ah-textura')) ||
          !(TAMANOS as readonly (string | undefined)[]).includes(tamano)) {
        v.add('grupo:ah-simbolo')
      }
    } else if (grupo === 'ah-nombre' &&
               !(TRATAMIENTOS as readonly (string | undefined)[]).includes(a.get('data-ah-tratamiento'))) {
      v.add('grupo:ah-nombre')
    }
  }
  if (!soloEspacios(g.texto)) v.add('xml')
  let k = 0
  for (const hijo of g.hijos) {
    if (hijo.nombre !== 'path') {
      v.add(['svg', 'title', 'g'].includes(hijo.nombre) ? `anidado:${hijo.nombre}` : `elemento:${hijo.nombre}`)
      continue
    }
    k += 1
    const id = hijo.atributos.get('id')
    if (id !== undefined) ids.push(id)
    chequearPath(hijo, grupo, etiquetaPath(etiquetaGrupo, k), tamano, v, fill, nodosSimbolo)
  }
  return k
}

export interface OpcionesChequeo {
  fill?: string | null
  topeNodos?: number | null
}

/** Violaciones de las reglas de la sección 10 del plan de W6 (ordenadas, sin repetir). Vacía = editable. */
export function svgEditable(svg: string, o: OpcionesChequeo = {}): string[] {
  const fill = o.fill ?? null
  const topeNodos = o.topeNodos ?? null
  let raiz: Nodo
  try {
    raiz = leerXml(svg)
  } catch (error) {
    if (error instanceof ErrorXml) return ['xml']
    throw error
  }
  if (raiz.nombre !== 'svg') return ['raiz']
  const v = new Set<string>()
  const a = raiz.atributos
  if (a.get('xmlns') !== SVG_NS) v.add('raiz')
  for (const clave of a.keys()) if (!ATRIBUTOS_SVG.includes(clave)) v.add(`atributo:svg@${clave}`)
  if (!soloEspacios(raiz.texto)) v.add('xml')
  const vb = VIEWBOX.exec(a.get('viewBox') ?? '')
  if (!vb || Number(vb[1]) <= 0 || Number(vb[2]) <= 0) v.add('viewbox')
  const w = a.get('width')
  const h = a.get('height')
  if (w === undefined || h === undefined || !POSITIVO.test(w) || !POSITIVO.test(h) || Number(w) <= 0 || Number(h) <= 0) {
    v.add('tamano')
  } else if (!v.has('viewbox') && !tamanoCoherente(Number(vb![1]), Number(vb![2]), Number(w), Number(h))) {
    v.add('tamano')
  }
  if (a.get('data-ah-version') !== VERSION) v.add('version')
  const variante = a.get('data-ah-variante')
  if (variante === undefined || !VARIANTE.test(variante)) v.add('variante')

  const ids: string[] = []
  const vistos = new Set<string | undefined>()
  const nodosSimbolo = { n: 0 }
  let paths = 0
  raiz.hijos.forEach((hijo, n) => {
    if (hijo.nombre === 'title') {
      if (n !== 0) v.add('anidado:title')
      for (const clave of hijo.atributos.keys()) v.add(`atributo:title@${clave}`)
      for (const nieto of hijo.hijos) v.add(`anidado:${nieto.nombre}`)
    } else if (hijo.nombre === 'g') {
      const id = hijo.atributos.get('id')
      if (id !== undefined) ids.push(id)
      paths += chequearGrupo(hijo, v, fill, ids, nodosSimbolo, vistos)
    } else if (hijo.nombre === 'svg' || hijo.nombre === 'path') {
      v.add(`anidado:${hijo.nombre}`)
    } else {
      v.add(`elemento:${hijo.nombre}`)
    }
  })
  const vistosIds = new Set<string>()
  for (const id of ids) {
    if (vistosIds.has(id)) v.add(`id_repetido:${id}`)
    vistosIds.add(id)
  }
  if (topeNodos !== null && nodosSimbolo.n > topeNodos) v.add('nodos')
  if (paths === 0) v.add('vacio')
  return [...v].sort()
}
