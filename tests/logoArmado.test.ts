// W6, paso 11: src/lib/logoArmado.ts (plan de W6, sección 12). Las medidas de V5-N y las PROVISIONALES van escritas acá
// a mano (no se leen del JSON): si alguien cambia shared/ai/logo_plantillas.json o el código, estos tests fallan.
// Se mide sobre el SVG de salida (cajas de tinta de los paths), con tolerancia de 0,01 U (U = 100 px).
// Entrada real: tests/fixtures/logo_armado_entrada.json (3 símbolos de L0 y glifos de nombre.py con la Bodoni del
// fixture; lo arma afterhours-ai/scripts/w6_paso11_fixture.py en la raíz). Los glifos sintéticos (rectángulos) sirven
// para los bordes exactos.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { luminance } from '../src/lib/color.ts'
import {
  armarLogo, cajaD, chequearChica, chequearCirculosSello, comandosD, contraste, cortarNombre, masClaro, masOscuro, PLANTILLAS, reglasDe, tipografiaDe,
  transformarD, VARIANTES, type Caja, type Matriz, type EntradaArmado, type Glifo, type Glifos, type LogoArmado, type Variante,
} from '../src/lib/logoArmado.ts'
import { leerXml, svgEditable, type Nodo } from '../src/lib/svgEditable.ts'
import { paridad } from '../scripts/logo_armado_fixture.ts'

const U = 100
const TOL = 0.01 * U
const PALETA = ['#F1F0E8', '#090909', '#C7FF3D', '#2A2A28', '#8F8E87'] // after-hours (catálogo)

interface Fixture {
  simbolos: { id: string; caso: 'cuadrado' | 'ancho' | 'alto'; svg: string; chica: { '16': { svg: string }; '32': { svg: string } } }[]
  nombres: Record<'corto' | 'medio' | 'largo' | 'musgo' | 'descendentes', Glifos>
  tagline: Glifos
  /** Decisión 3 y 4 de Nacho: el nombre y el texto del sello, los dos en mayúsculas con espaciado amplio */
  sello: { nombre: Glifos; texto: Glifos }
}
const FX: Fixture = JSON.parse(readFileSync(new URL('./fixtures/logo_armado_entrada.json', import.meta.url), 'utf8'))
const simbolo = (caso: string) => FX.simbolos.find((s) => s.caso === caso)!

function entrada(caso: string, nombre: Glifos = FX.nombres.medio, extra: Partial<EntradaArmado> = {}): EntradaArmado {
  return { simbolo: simbolo(caso), nombre, tagline: FX.tagline, sello: FX.sello, colores: PALETA, titulo: nombre.texto, ...extra }
}

const cache = new Map<string, LogoArmado>()
function armado(caso: string): LogoArmado {
  if (!cache.has(caso)) cache.set(caso, armarLogo(entrada(caso)))
  return cache.get(caso)!
}

// ----- Medición sobre el SVG de salida. ----- //
interface PathMedido { id: string; glifo: string | undefined; d: string; caja: Caja; attrs: Map<string, string> }
interface Medido { raiz: Nodo; vb: [number, number]; grupos: Map<string, PathMedido[]> }

function medir(svg: string): Medido {
  const raiz = leerXml(svg)
  const vb = raiz.atributos.get('viewBox')!.split(' ').map(Number)
  const grupos = new Map<string, PathMedido[]>()
  for (const g of raiz.hijos.filter((h) => h.nombre === 'g')) {
    grupos.set(g.atributos.get('id')!, g.hijos.map((p) => ({
      id: p.atributos.get('id')!, glifo: p.atributos.get('data-ah-glifo'), d: p.atributos.get('d')!,
      caja: cajaD(p.atributos.get('d')!), attrs: p.atributos,
    })))
  }
  return { raiz, vb: [vb[2], vb[3]], grupos }
}

function caja(paths: PathMedido[]): Caja {
  return [Math.min(...paths.map((p) => p.caja[0])), Math.min(...paths.map((p) => p.caja[1])),
    Math.max(...paths.map((p) => p.caja[2])), Math.max(...paths.map((p) => p.caja[3]))]
}

const alto = (c: Caja) => c[3] - c[1]
const centroX = (c: Caja) => (c[0] + c[2]) / 2
const centroY = (c: Caja) => (c[1] + c[3]) / 2

function cerca(real: number, esperado: number, que: string, tol = TOL) {
  assert.ok(Math.abs(real - esperado) <= tol, `${que}: ${real} (se esperaba ${esperado} ± ${tol})`)
}

function primerH(m: Medido, grupo: string): PathMedido {
  const p = m.grupos.get(grupo)!.find((x) => x.glifo === 'H')
  assert.ok(p, `no hay H en ${grupo}`)
  return p
}

// ----- Glifos sintéticos: rectángulos de tinta exacta (sin márgenes laterales). ----- //
function rect(x: number, w: number, h: number): string {
  return `M${x} 0 L${x + w} 0 L${x + w} ${-h} L${x} ${-h} Z`
}

/** "A" = rectángulo de `w` x 700 con avance w; " " = espacio sin contorno con avance `espacio`. */
function sinteticos(texto: string, w = 600, espacio = 300, tratamiento: string | null = 'mayusculas-normal'): Glifos {
  const glifos: Glifo[] = []
  let x = 0
  for (const ch of texto) {
    if (ch === ' ') {
      glifos.push({ texto: ' ', x, avance: espacio, d: null })
      x += espacio
    } else {
      glifos.push({ texto: ch, x, avance: w, d: rect(x, w, 700) })
      x += w
    }
  }
  return { texto, tratamiento, unidades_em: 1000, glifos, metricas: { alto_mayuscula: 700, avance: x } }
}

// ----- Geometría de los paths. ----- //
test('cajaD usa los extremos de las curvas, no los puntos de control', () => {
  assert.deepEqual(cajaD('M0 0 C0 100 100 100 100 0'), [0, 0, 100, 75])
  assert.deepEqual(cajaD('M0 0 Q50 100 100 0'), [0, 0, 100, 50])
  // S refleja el segundo control de la C anterior: (100, -100); el mínimo queda en -75
  assert.deepEqual(cajaD('M0 0 C0 100 100 100 100 0 S200 -100 200 0'), [0, -75, 200, 75])
  // T refleja el control de la Q anterior: (150, -100)
  assert.deepEqual(cajaD('M0 0 Q50 100 100 0 T200 0'), [0, -50, 200, 50])
  assert.deepEqual(cajaD('M10 10 H30 V-5 Z'), [10, -5, 30, 10])
  // S sin C antes: el primer control es el punto actual. En y, la cúbica (0, 0, 100, 0) tiene el máximo en t = 2/3:
  // 3 t^2 (1 - t) 100 = 44,44…
  const s = cajaD('M0 0 S100 100 100 0')
  assert.deepEqual(s.slice(0, 3), [0, 0, 100])
  cerca(s[3], 400 / 9, 'máximo de la S', 1e-9)
})

test('P5: transformarD con C, Q, S y T rotados, y el punto actual para el H/V que sigue', () => {
  const R90: Matriz = [0, 1, -1, 0, 0, 0] // x' = -y, y' = x (a mano)
  assert.equal(transformarD('M0 0 C10 0 20 10 20 20', R90), 'M0 0 C0 10 -10 20 -20 20')
  assert.equal(transformarD('M0 0 Q10 0 10 10', R90), 'M0 0 Q0 10 -10 10')
  assert.equal(transformarD('M0 0 S10 0 10 10', R90), 'M0 0 S0 10 -10 10')
  assert.equal(transformarD('M0 0 Q10 0 10 10 T20 20', R90), 'M0 0 Q0 10 -10 10 T-20 20')
  // el punto actual después de una curva sale de su último punto: V usa la x y H usa la y de ese punto
  assert.equal(transformarD('M0 0 C10 0 20 10 20 20 V30', R90), 'M0 0 C0 10 -10 20 -20 20 L-30 20')
  assert.equal(transformarD('M0 0 C10 0 20 10 20 20 H30', R90), 'M0 0 C0 10 -10 20 -20 20 L-20 30')
  assert.equal(transformarD('M0 0 Q10 0 10 10 V20', R90), 'M0 0 Q0 10 -10 10 L-20 10')
  assert.equal(transformarD('M0 0 S10 0 10 10 H30', R90), 'M0 0 S0 10 -10 10 L-10 30')
  // con una escala distinta en cada eje y una traslación
  assert.equal(transformarD('M1 2 C3 4 5 6 7 8', [2, 0, 0, 3, 10, 20]), 'M12 26 C16 32 20 38 24 44')
})

test('P5: transformarD con varios M y Z: el inicio de cada subpath', () => {
  const R90: Matriz = [0, 1, -1, 0, 0, 0]
  // el segundo M cambia el inicio: después de su Z, el H sale de (5, 5) y no de (0, 0)
  assert.equal(transformarD('M0 0 L10 0 Z M5 5 L5 10 Z H20', R90), 'M0 0 L0 10 Z M-5 5 L-10 5 Z L-5 20')
  // un M con varios pares (los siguientes son L implícitos)
  assert.equal(transformarD('M0 0 10 0 10 10', R90), 'M0 0 0 10 -10 10')
  assert.equal(transformarD('M0 0 L4 0 Z M10 10 V20 Z V5', R90), 'M0 0 L0 4 Z M-10 10 L-20 10 Z L-5 10')
})

test('transformarD: escala y traslada; con rotación H y V pasan a L; S y T quedan', () => {
  assert.equal(transformarD('M0 0 H10 V20 Z', [2, 0, 0, 2, 1, 1]), 'M1 1 H21 V41 Z')
  assert.equal(transformarD('M0 0 H10 V20 Z', [0, 1, -1, 0, 0, 0]), 'M0 0 L0 10 L-20 10 Z')
  assert.equal(transformarD('M0 0 H10 10 20 V5 Z M3 3 V4', [0, 1, -1, 0, 0, 0]), 'M0 0 L0 10 0 10 0 20 L-5 20 Z M-3 3 L-4 3')
  assert.equal(transformarD('M0 0 S10 10 20 0 T30 0', [1, 0, 0, 1, 5, 5]), 'M5 5 S15 15 25 5 T35 5')
  assert.equal(transformarD('M0.004 1 L2 2', [1, 0, 0, 1, 0, 0]), 'M0 1 L2 2')
  assert.throws(() => transformarD('M0 0 l10 10', [1, 0, 0, 1, 0, 0]), /no permitido/)
  assert.throws(() => transformarD('M0 0 A1 1 0 0 1 2 2', [1, 0, 0, 1, 0, 0]), /no permitido/)
  assert.deepEqual(comandosD('M1 2 L3 4 Z'), [['M', [1, 2]], ['L', [3, 4]], ['Z', []]])
})

// ----- Color. ----- //
test('color: el más oscuro sobre el más claro (port de l0_plantilla.py)', () => {
  const lumL0 = (c: number) => {
    const v = c / 255
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  }
  for (let c = 0; c < 256; c += 1) assert.equal(luminance([c, 0, 0]), 0.2126 * lumL0(c), `canal ${c}`)
  assert.equal(masOscuro(PALETA), '#090909')
  assert.equal(masClaro(PALETA), '#F1F0E8')
  assert.equal(masOscuro(['#808080', '#000000', '#000000']), '#000000')
  assert.equal(masClaro(['#FFFFFF', '#ffffff']), '#FFFFFF')
  assert.equal(contraste('#000000', '#FFFFFF'), 21)
  assert.equal(contraste('#FFFFFF', '#000000'), 21)
  const r = armado('cuadrado')
  assert.equal(r.color, '#090909')
  assert.equal(r.fondo, '#f1f0e8')
  assert.equal(r.contraste, contraste('#090909', '#F1F0E8'))
  for (const v of VARIANTES) {
    const fills = new Set([...r.variantes[v].svg.matchAll(/fill="(#[0-9a-f]{6})"/g)].map((x) => x[1]))
    assert.deepEqual([...fills], ['#090909'], v)
  }
})

// ----- Las plantillas (los números de V5-N y los PROVISIONALES, fijados a mano). ----- //
test('logo_plantillas.json: medidas de V5-N y provisionales del paso 11', () => {
  const p = PLANTILLAS
  assert.equal(p.provisional, true)
  assert.equal(p.unidad_px, 100)
  assert.equal(p.aire, 0.25)
  assert.deepEqual(p.espaciado_em, { ajustado: -0.02, normal: 0, amplio: 0.12 })
  assert.deepEqual(p.nombre_largo, { achica_hasta: 0.6, lineas_max: 2, interlineado_mayuscula: 1.7, ancho_max: { horizontal: 4, vertical: 3 } })
  assert.deepEqual(p.horizontal, { alto_simbolo: 1, alto_mayuscula: 0.4, separacion: 0.25, separacion_ancho: 0.2, tagline_proporcion: 0.35, tagline_separacion: 0.1 })
  assert.deepEqual(p.vertical, { alto_simbolo: 1, alto_simbolo_alto: 0.8, alto_mayuscula: 0.3, separacion: 0.3, tagline_proporcion: 0.35, tagline_separacion: 0.12 })
  assert.deepEqual(p.isotipo, { alto_simbolo: 1 })
  // V5-N: diámetro 2,4 y círculo interno 1,2. Nacho (30/11) pidió el texto más chico y los círculos finos: los números que
  // siguen son PROVISIONALES (Claude), uno por clave.
  assert.deepEqual(p.sello, { diametro: 2.4, circulo_interno: 1.2, alto_mayuscula: 0.12, circulos_grosor: 0.02, arco_texto_max_grados: 150,
    separador_diametro: 0.3, aire_simbolo: 0.04 })
  assert.equal((p as { circulos_sello?: string }).circulos_sello, 'dos-finos')
  assert.deepEqual(p.chica, { lados: [16, 32], aire: 0 })
  assert.equal(tipografiaDe('nombre'), 'titular')
  assert.equal(tipografiaDe('tagline'), 'texto')
  assert.equal(tipografiaDe('sello'), 'titular')
  assert.equal(tipografiaDe('sello_nombre'), 'titular')
  // Decisión 4 de Nacho: el sello con la titular, siempre en MAYÚSCULAS con espaciado amplio
  for (const rol of ['sello', 'sello_nombre'] as const) {
    assert.deepEqual(p.textos[rol], { tipografia: 'titular', caja: 'mayusculas', espaciado: 'amplio' }, rol)
  }
  assert.equal(p.textos.tagline.caja, 'como_viene')
})

test('reglasDe: cada variante con sus reglas, los números puestos y la fuente', () => {
  for (const v of VARIANTES) {
    const reglas = reglasDe(v)
    assert.ok(reglas.length > 0, v)
    for (const r of reglas) {
      assert.doesNotMatch(r.texto, /[{}]/, `${v}: ${r.texto}`)
      assert.ok(r.fuente.startsWith('V5-N') || r.fuente.startsWith('PROVISIONAL') || r.fuente.startsWith('Decidido (Nacho'), r.fuente)
      assert.equal(r.claude, r.fuente.includes('Claude'))
    }
  }
  // Decisión 1 de Nacho (30/11): lo de tinta a tinta ya no es PROVISIONAL
  for (const v of ['vertical', 'horizontal-tagline', 'vertical-tagline'] as const) {
    const r = reglasDe(v).find((x) => x.texto.includes('tinta a tinta'))
    assert.ok(r, `${v}: sin la regla de tinta a tinta`)
    assert.equal(r.fuente, 'Decidido (Nacho, 30/11)', v)
    assert.equal(r.claude, false, v)
  }
  const v = reglasDe('vertical').map((r) => r.texto)
  assert.ok(v.includes('Símbolo alto: el símbolo baja a 0.8; la separación y el nombre no cambian.'), v.join('\n'))
  assert.ok(reglasDe('horizontal-tagline').some((r) => r.texto.includes('0.35 del alto de mayúscula del nombre') && !r.claude))
  // Decisión 3 de Nacho: dos círculos finos, el nombre arriba y el texto del sello abajo con un "·" de cada lado
  const sello = reglasDe('sello')
  assert.ok(sello.some((r) => r.texto.startsWith('Dos círculos finos') && r.fuente === 'Decidido (Nacho, 30/11)' && !r.claude), sello.map((r) => r.texto).join('\n'))
  assert.ok(sello.some((r) => r.texto.includes('0.02') && r.claude), 'el grosor 0.02 es PROVISIONAL (Claude)')
  assert.ok(sello.some((r) => r.texto.includes('0.12') && r.claude), 'el tamaño 0.12 es PROVISIONAL (Claude)')
  assert.ok(sello.every((r) => !r.texto.startsWith('Sin círculos')), 'ya no hay una regla de sin círculos')
  assert.ok(reglasDe('isotipo-16').every((r) => r.claude))
  assert.ok(reglasDe('horizontal').some((r) => r.texto.startsWith('Aire de 0.25') && r.claude))
})

test('reglas: la unidad (100 px) y el color son PROVISIONAL (Claude), no V5-N (S1 y S2 de la revisión)', () => {
  const comunes = reglasDe('horizontal')
  const unidad = comunes.find((r) => r.texto.includes('100 px'))
  assert.ok(unidad, 'no hay regla de la unidad')
  assert.equal(unidad.claude, true)
  assert.ok(unidad.fuente.startsWith('PROVISIONAL'), unidad.fuente)
  const color = comunes.find((r) => r.texto.startsWith('Color:'))
  assert.ok(color, 'no hay regla de color')
  assert.equal(color.claude, true)
  assert.ok(color.fuente.startsWith('PROVISIONAL'), color.fuente)
})

test('reglas: ningún número del JSON escrito como literal en el texto (P4: el 35 % sale de tagline_proporcion)', () => {
  for (const [grupo, reglas] of Object.entries(PLANTILLAS.reglas)) {
    for (const r of reglas) assert.doesNotMatch(r.texto, /%/, `${grupo}: ${r.texto}`)
  }
  const h = reglasDe('horizontal-tagline').map((r) => r.texto).join('\n')
  assert.match(h, /La proporción 0\.35 es del alto de mayúscula del nombre sin achicar/)
  const v = reglasDe('vertical-tagline').map((r) => r.texto).join('\n')
  assert.match(v, /La proporción 0\.35 es del alto de mayúscula del nombre sin achicar/)
})

// ----- Variantes con los 3 símbolos reales de L0. ----- //
for (const caso of ['cuadrado', 'ancho', 'alto'] as const) {
  test(`horizontal con el símbolo ${caso}: V5-N`, () => {
    const m = medir(armado(caso).variantes.horizontal.svg)
    const s = caja(m.grupos.get('ah-simbolo')!)
    const n = caja(m.grupos.get('ah-nombre')!)
    const h = primerH(m, 'ah-nombre')
    cerca(alto(s), 1 * U, 'alto del símbolo')
    cerca(alto(h.caja), 0.4 * U, 'alto de mayúscula del nombre')
    cerca(n[0] - s[2], (caso === 'ancho' ? 0.2 : 0.25) * U, 'separación')
    if (caso === 'ancho') cerca(h.caja[3], s[3], 'nombre alineado a la base')
    else cerca(centroY(h.caja), centroY(s), 'nombre centrado en vertical')
    assert.equal(m.grupos.has('ah-tagline'), false)
    // aire de 0,25 por lado
    const todo = caja([...m.grupos.values()].flat())
    cerca(todo[0], 0.25 * U, 'aire izquierdo')
    cerca(todo[1], 0.25 * U, 'aire de arriba')
    cerca(m.vb[0] - todo[2], 0.25 * U, 'aire derecho')
    cerca(m.vb[1] - todo[3], 0.25 * U, 'aire de abajo')
  })

  test(`horizontal-tagline con el símbolo ${caso}: V5-N`, () => {
    const m = medir(armado(caso).variantes['horizontal-tagline'].svg)
    const s = caja(m.grupos.get('ah-simbolo')!)
    const n = caja(m.grupos.get('ah-nombre')!)
    const h = primerH(m, 'ah-nombre')
    const t = m.grupos.get('ah-tagline')!
    const th = t[0] // "Hecho …": la H es el primer path del tagline
    cerca(alto(h.caja), 0.4 * U, 'alto de mayúscula del nombre')
    cerca(alto(th.caja), 0.35 * 0.4 * U, 'tagline al 35 % del alto de mayúscula')
    cerca(caja(t)[1] - n[3], 0.1 * U, 'tagline 0,1 debajo, de tinta a tinta')
    cerca(caja(t)[0], n[0], 'tagline alineado a la izquierda con el nombre')
    cerca(n[0] - s[2], (caso === 'ancho' ? 0.2 : 0.25) * U, 'separación')
    assert.equal(t.every((p) => p.glifo === undefined), true)
  })

  test(`vertical con el símbolo ${caso}: V5-N`, () => {
    const m = medir(armado(caso).variantes.vertical.svg)
    const s = caja(m.grupos.get('ah-simbolo')!)
    const n = caja(m.grupos.get('ah-nombre')!)
    const h = primerH(m, 'ah-nombre')
    cerca(alto(s), (caso === 'alto' ? 0.8 : 1) * U, 'alto del símbolo')
    cerca(alto(h.caja), 0.3 * U, 'alto de mayúscula (no se achica con el símbolo alto)')
    cerca(n[1] - s[3], 0.3 * U, 'separación de tinta a tinta (no se achica con el símbolo alto)')
    cerca(centroX(n), centroX(s), 'nombre centrado')
  })

  test(`vertical-tagline con el símbolo ${caso}: V5-N`, () => {
    const m = medir(armado(caso).variantes['vertical-tagline'].svg)
    const s = caja(m.grupos.get('ah-simbolo')!)
    const t = m.grupos.get('ah-tagline')!
    cerca(alto(t[0].caja), 0.35 * 0.3 * U, 'tagline al 35 % del alto de mayúscula')
    cerca(caja(t)[1] - caja(m.grupos.get('ah-nombre')!)[3], 0.12 * U, 'tagline 0,12 debajo, de tinta a tinta')
    cerca(centroX(caja(t)), centroX(s), 'tagline centrado')
  })

  test(`isotipo con el símbolo ${caso}: 0,25 de aire por lado`, () => {
    const m = medir(armado(caso).variantes.isotipo.svg)
    const s = caja(m.grupos.get('ah-simbolo')!)
    cerca(alto(s), U, 'alto del símbolo')
    cerca(s[0], 0.25 * U, 'aire izquierdo')
    cerca(s[1], 0.25 * U, 'aire de arriba')
    cerca(m.vb[0], s[2] - s[0] + 0.5 * U, 'ancho')
    cerca(m.vb[1], 1.5 * U, 'alto')
    assert.deepEqual([...m.grupos.keys()], ['ah-simbolo'])
  })

  test(`sello con el símbolo ${caso}: dos círculos finos en los bordes de la banda, símbolo adentro, texto en la banda`, () => {
    const m = medir(armado(caso).variantes.sello.svg)
    // Decisión 3 de Nacho. Los números de abajo están escritos a mano: círculos de grosor 2 px (0,02 U, PROVISIONAL) centrados en
    // r = 120 y r = 60 (V5-N: diámetro 2,4 y círculo interno 1,2); el aire de 25 px va alrededor del borde de afuera del anillo.
    cerca(m.vb[0], 2.92 * U, 'ancho (2,4 + el grosor + aire)')
    cerca(m.vb[1], 2.92 * U, 'alto (2,4 + el grosor + aire)')
    const c = 1.46 * U
    const s = caja(m.grupos.get('ah-simbolo')!)
    cerca(centroX(s), c, 'símbolo centrado (x)')
    cerca(centroY(s), c, 'símbolo centrado (y)')
    // el símbolo entra en el círculo interno con aire: radio 60 - 1 (media línea) - 4 (aire_simbolo 0,04) = 55 -> diagonal 1,1 U
    cerca(Math.hypot(s[2] - s[0], s[3] - s[1]), 1.1 * U, 'diagonal del símbolo')
    const sello = m.grupos.get('ah-sello')!
    const [exterior, interior] = sello
    for (const [p, r, que] of [[exterior, 120, 'exterior'], [interior, 60, 'interior']] as const) {
      assert.equal(p.glifo, undefined, `${que}: un anillo no es un glifo`)
      const [fuera, dentro] = p.d.split(/(?=M)/).map(cajaD)
      assert.equal(p.d.split(/(?=M)/).length, 2, `${que}: dos círculos (borde de afuera y borde de adentro)`)
      cerca((fuera[2] - fuera[0]) / 2, r + 1, `${que}: radio de afuera`)
      cerca((dentro[2] - dentro[0]) / 2, r - 1, `${que}: radio de adentro (grosor 2 px)`)
      cerca(centroX(fuera), c, `${que}: centrado (x)`)
      cerca(centroY(fuera), c, `${que}: centrado (y)`)
      cerca(centroX(dentro), c, `${que}: el círculo de adentro, centrado (x)`)
      assert.equal(p.attrs.get('fill-rule'), 'nonzero', que)
      // un anillo, no un disco: con nonzero el borde de adentro tiene que girar al revés que el de afuera (áreas con signo opuesto)
      const [a1, a2] = p.d.split(/(?=M)/).map(areaConSigno)
      assert.ok(a1 * a2 < 0, `${que}: el hueco gira como el borde de afuera (áreas ${a1.toFixed(0)} y ${a2.toFixed(0)}): sería un disco`)
      assert.ok(Math.abs(a1) > Math.abs(a2), `${que}: el borde de afuera encierra más que el de adentro`)
    }
    // lo que tiene `data-ah-glifo` es texto (nombre arriba y texto del sello abajo); los anillos y los dos puntos no
    const glifos = sello.filter((p) => p.glifo !== undefined)
    assert.ok(glifos.length > 10, `${glifos.length} glifos de texto`)
    for (const p of glifos) {
      const rr = comandosD(p.d).flatMap(([cmd, nums]) => {
        const r: number[] = []
        if (cmd === 'Z') return r
        for (let i = 0; i < nums.length; i += 2) r.push(Math.hypot(nums[i] - c, nums[i + 1] - c))
        return r
      })
      for (const r of rr) assert.ok(r >= 61 - TOL && r <= 119 + TOL, `${p.id}: el texto queda dentro de la banda entre los dos círculos (radio ${r})`)
    }
    assert.equal(m.grupos.has('ah-nombre'), false)
  })

  test(`16 y 32 px con el símbolo ${caso}: la versión engrosada, recoloreada`, () => {
    const r = armado(caso)
    for (const lado of ['16', '32'] as const) {
      const sal = medir(r.variantes[`isotipo-${lado}`].svg)
      const ent = medir(simbolo(caso).chica[lado].svg)
      assert.equal(sal.raiz.atributos.get('data-ah-variante'), 'isotipo')
      assert.equal(sal.raiz.atributos.get('viewBox'), ent.raiz.atributos.get('viewBox'))
      for (const k of ['width', 'height']) assert.equal(sal.raiz.atributos.get(k), ent.raiz.atributos.get(k))
      const w = Number(sal.raiz.atributos.get('width'))
      const hh = Number(sal.raiz.atributos.get('height'))
      assert.equal(Math.max(w, hh), Number(lado))
      const ps = sal.grupos.get('ah-simbolo')!
      const pe = ent.grupos.get('ah-simbolo')!
      assert.deepEqual(ps.map((p) => p.d), pe.map((p) => p.d))
      for (const [a, b] of ps.map((p, i) => [p, pe[i]] as const)) {
        assert.equal(a.attrs.get('stroke'), '#090909')
        assert.equal(a.attrs.get('fill'), '#090909')
        assert.equal(a.attrs.get('stroke-width'), b.attrs.get('stroke-width'))
        assert.ok(Number(a.attrs.get('stroke-width')) > 0)
      }
      assert.match(r.variantes[`isotipo-${lado}`].svg, /data-ah-tamano="chico"/)
    }
  })
}

test('toda salida pasa svgEditable, también con el tope del logo (330)', () => {
  for (const s of FX.simbolos) {
    for (const nombre of Object.values(FX.nombres)) {
      const r = armarLogo(entrada(s.caso, nombre, { topeNodos: 330 }))
      for (const v of VARIANTES) {
        assert.deepEqual(svgEditable(r.variantes[v].svg, { fill: r.color, topeNodos: 330 }), [], `${s.caso} ${v}`)
        assert.match(r.variantes[v].svg, new RegExp(`data-ah-variante="${v.replace(/-(16|32)$/, '')}"`))
        assert.match(r.variantes[v].svg, new RegExp(`<title>${nombre.texto}</title>`))
      }
    }
  }
})

test('una salida que no pasa svgEditable es un error, no se esconde', () => {
  // 182 nodos del símbolo contra un tope de 10: svgEditable da `nodos` y armarLogo tiene que lanzar
  assert.throws(() => armarLogo(entrada('cuadrado', FX.nombres.medio, { topeNodos: 10 })), /no pasa svgEditable: nodos/)
})

test('entradas rotas: error claro', () => {
  const roto = simbolo('cuadrado').svg.replace(' fill-rule="evenodd"', '')
  assert.throws(() => armarLogo({ ...entrada('cuadrado'), simbolo: { ...simbolo('cuadrado'), svg: roto } }), /símbolo grande no pasa svgEditable/)
  assert.throws(() => armarLogo({ ...entrada('cuadrado'), simbolo: { ...simbolo('cuadrado'), svg: simbolo('cuadrado').chica['16'].svg } }), /grande/)
  assert.throws(() => armarLogo(entrada('cuadrado', { ...FX.nombres.medio, unidades_em: 2048 })), /1000 unidades/)
  assert.throws(() => armarLogo(entrada('cuadrado', { ...FX.nombres.medio, tratamiento: 'negrita' })), /tratamiento/)
  assert.throws(() => armarLogo(entrada('cuadrado', { ...FX.nombres.medio, metricas: { alto_mayuscula: null, avance: 1 } })), /alto de mayúscula/)
  assert.throws(() => armarLogo(entrada('cuadrado', FX.nombres.medio, { colores: ['#000000'] })), /2 colores/)
  assert.throws(() => armarLogo(entrada('cuadrado', FX.nombres.medio, { colores: ['#000000', 'negro'] })), /color no válido/)
})

test('P2: la chica tiene que ser del mismo símbolo que la grande (dhash, caso y textura)', () => {
  const cuad = simbolo('cuadrado')
  // otra chica (de otro símbolo): cambia dhash y caso
  assert.throws(() => armarLogo({ ...entrada('cuadrado'), simbolo: { svg: cuad.svg, chica: simbolo('ancho').chica } }), /mismo símbolo/)
  for (const [atributo, valor] of [['data-ah-dhash', '0123456789abcdef'], ['data-ah-caso', 'alto'], ['data-ah-textura', 'rough']]) {
    const chica = { ...cuad.chica, '16': { svg: cuad.chica['16'].svg.replace(new RegExp(`${atributo}="[^"]*"`), `${atributo}="${valor}"`) } }
    assert.notEqual(chica['16'].svg, cuad.chica['16'].svg, atributo)
    assert.throws(() => armarLogo({ ...entrada('cuadrado'), simbolo: { svg: cuad.svg, chica } }), /mismo símbolo/, atributo)
  }
  // la 32 también
  const chica32 = { ...cuad.chica, '32': { svg: cuad.chica['32'].svg.replace(/data-ah-dhash="[^"]*"/, 'data-ah-dhash="0123456789abcdef"') } }
  assert.throws(() => armarLogo({ ...entrada('cuadrado'), simbolo: { svg: cuad.svg, chica: chica32 } }), /mismo símbolo/)
})

test('P4: chica.aire distinto de 0 es un error (no está implementado) y chica.lados no puede estar vacío', () => {
  assert.doesNotThrow(() => chequearChica({ lados: [16, 32], aire: 0 }))
  assert.throws(() => chequearChica({ lados: [16, 32], aire: 0.1 }), /chica con aire no está implementada/)
  assert.throws(() => chequearChica({ lados: [16, 32], aire: -1 }), /chica con aire/)
  assert.throws(() => chequearChica({ lados: [], aire: 0 }), /lados está vacío/)
  assert.deepEqual(PLANTILLAS.chica, { lados: [16, 32], aire: 0 })
})

test('P3: metricas.avance tiene que ser > 0 en nombre, tagline y los dos textos del sello', () => {
  for (const rol of ['nombre', 'tagline', 'sello_nombre', 'sello'] as const) {
    const base = rol === 'nombre' ? FX.nombres.medio : rol === 'tagline' ? FX.tagline : rol === 'sello_nombre' ? FX.sello.nombre : FX.sello.texto
    for (const avance of [0, -5]) {
      const roto = { ...base, metricas: { ...base.metricas, avance } }
      const e = rol === 'nombre' ? entrada('cuadrado', roto)
        : rol === 'tagline' ? { ...entrada('cuadrado'), tagline: roto }
          : { ...entrada('cuadrado'), sello: rol === 'sello_nombre' ? { ...FX.sello, nombre: roto } : { ...FX.sello, texto: roto } }
      assert.throws(() => armarLogo(e), new RegExp(`${rol}: avance`), `${rol} avance ${avance}`)
    }
  }
})

test('P5: un carácter ilegal en XML 1.0 en el título hace fallar svgEditable (no se esconde)', () => {
  assert.throws(() => armarLogo({ ...entrada('cuadrado'), titulo: 'Hola\x01Mundo' }), /no pasa svgEditable: xml/)
  assert.throws(() => armarLogo({ ...entrada('cuadrado'), titulo: 'Hola\u{FFFE}Mundo' }), /no pasa svgEditable: xml/)
  assert.doesNotThrow(() => armarLogo({ ...entrada('cuadrado'), titulo: 'Hola\tMundo ñ 😀' }))
})

test('glifos: data-ah-glifo escapado, espacios sin path e ids correlativos', () => {
  const g = sinteticos('A"& <B')
  const r = armarLogo(entrada('cuadrado', g))
  const m = medir(r.variantes.horizontal.svg)
  const n = m.grupos.get('ah-nombre')!
  assert.deepEqual(n.map((p) => p.glifo), ['A', '"', '&', '<', 'B'])
  assert.deepEqual(n.map((p) => p.id), ['ah-nombre-01', 'ah-nombre-02', 'ah-nombre-03', 'ah-nombre-04', 'ah-nombre-05'])
  assert.match(r.variantes.horizontal.svg, /data-ah-glifo="&quot;"/)
  assert.match(r.variantes.horizontal.svg, /data-ah-glifo="&amp;"/)
  assert.match(r.variantes.horizontal.svg, /data-ah-glifo="&lt;"/)
  assert.match(r.variantes.horizontal.svg, /data-ah-tratamiento="mayusculas-normal"/)
  assert.ok(n.every((p) => p.attrs.get('fill-rule') === 'nonzero'))
  assert.ok(m.grupos.get('ah-simbolo')!.every((p) => p.attrs.get('fill-rule') === 'evenodd'))
})

// ----- Nombre largo (V5-N: hasta el 60 % y después 2 líneas; anchos máximos PROVISIONALES). ----- //
test('cortarNombre: 60 % justo queda en 1 línea; apenas menos pasa a 2', () => {
  // un glifo de 1000 de ancho (sin espacio) y uno con espacio; escala 1 y ancho máximo 600 -> f = 0,6 exacto
  const justo = sinteticos('A B', 350, 300) // tinta de 0 a 1000
  assert.equal(cortarNombre(justo, 1, 600).lineas.length, 1)
  assert.equal(cortarNombre(justo, 1, 600).f, 0.6)
  const pasa = cortarNombre(justo, 1, 599.9)
  assert.equal(pasa.lineas.length, 2)
  assert.equal(pasa.f, 1) // cada línea mide 350 y entra en 599,9
  // sin espacios: 1 línea y se achica lo que haga falta (PROVISIONAL)
  const sin = cortarNombre(sinteticos('AAAAAAAAAA', 100), 1, 300)
  assert.equal(sin.lineas.length, 1)
  assert.equal(sin.f, 0.3)
})

test('cortarNombre: corta en el espacio que deja más corta la línea más larga', () => {
  // "AAA AA AAAA" con glifos y espacios de 100: en el 1.er espacio, 300 y 700; en el 2.º, 600 y 400 -> el 2.º
  const r = cortarNombre(sinteticos('AAA AA AAAA', 100, 100), 1, 200)
  assert.equal(r.lineas.length, 2)
  assert.deepEqual(r.lineas.map((l) => l.glifos.map((g) => g.texto).join('')), ['AAA AA', 'AAAA'])
  assert.equal(r.f, 200 / 600)
  // con dos líneas que igual no entran al 60 %, se achica lo necesario (PROVISIONAL)
  assert.ok(r.f < 0.6)
})

test('nombre en 2 líneas en la horizontal: interlineado 1,7, bloque centrado y alineado a la izquierda', () => {
  // 20 glifos de 800 + espacio: en 1 línea, 16.300 unidades = 931 px con la escala 40/700 (f 0,43 < 0,6) -> 2 líneas
  // de 8.000 unidades = 457 px, que se achican a 400 px (f 0,875)
  const g = sinteticos('AAAAAAAAAA AAAAAAAAAA', 800, 300)
  const r = armarLogo(entrada('cuadrado', g))
  const v = r.variantes.horizontal
  assert.equal(v.medidas.nombre!.lineas, 2)
  const f = (4 * U) / (8000 * (40 / 700))
  cerca(v.medidas.nombre!.f, f, 'factor', 1e-9)
  const m = medir(v.svg)
  const s = caja(m.grupos.get('ah-simbolo')!)
  const n = m.grupos.get('ah-nombre')!
  const l1 = n.slice(0, 10)
  const l2 = n.slice(10)
  const cap = 0.4 * U * f
  for (const p of n) cerca(alto(p.caja), cap, 'alto de mayúscula achicado')
  const b1 = caja(l1)[3]
  const b2 = caja(l2)[3]
  cerca(b2 - b1, 1.7 * cap, 'interlineado')
  cerca(((b1 - cap) + b2) / 2, centroY(s), 'bloque centrado en el símbolo')
  cerca(caja(l1)[0], s[2] + 0.25 * U, 'línea 1 a 0,25 del símbolo')
  cerca(caja(l2)[0], s[2] + 0.25 * U, 'línea 2 alineada a la izquierda')
  cerca(caja(l1)[2] - caja(l1)[0], 4 * U, 'ancho máximo de la horizontal')
})

test('nombre en 2 líneas con símbolo ancho: la última línea en la base', () => {
  const g = sinteticos('AAAAAAAAAA AAAAAAAAAA', 800, 300)
  const m = medir(armarLogo(entrada('ancho', g)).variantes.horizontal.svg)
  const s = caja(m.grupos.get('ah-simbolo')!)
  const n = m.grupos.get('ah-nombre')!
  cerca(caja(n.slice(10))[3], s[3], 'última línea en la base')
  cerca(caja(n)[0] - s[2], 0.2 * U, 'separación del símbolo ancho')
})

test('nombre achicado en 1 línea (entre el 60 % y el 100 %) en la vertical, centrado', () => {
  const g = sinteticos('AAAAAAAAAAAAAAAAAAA', 400) // 7.600 unidades -> 325,7 px en la vertical (máximo 300): f 0,92
  const v = armarLogo(entrada('cuadrado', g)).variantes.vertical
  const f = (3 * U) / (7600 * (30 / 700))
  assert.ok(f > 0.6 && f < 1)
  cerca(v.medidas.nombre!.f, f, 'factor', 1e-9)
  assert.equal(v.medidas.nombre!.lineas, 1)
  const m = medir(v.svg)
  const n = caja(m.grupos.get('ah-nombre')!)
  const s = caja(m.grupos.get('ah-simbolo')!)
  cerca(n[2] - n[0], 3 * U, 'ancho máximo de la vertical')
  cerca(alto(n), 0.3 * U * f, 'alto de mayúscula achicado')
  cerca(centroX(n), centroX(s), 'centrado')
  cerca(n[1] - s[3], 0.3 * U, 'separación')
})

test('nombre en 2 líneas en la vertical: cada línea centrada, interlineado 1,7', () => {
  // 10 x 800 + 300 + 5 x 800 = 12.300 unidades en 1 línea = 527,1 px con la escala 30/700 (f 0,57 < 0,6) -> 2 líneas
  const g = sinteticos('AAAAAAAAAA AAAAA', 800, 300)
  const v = armarLogo(entrada('alto', g)).variantes.vertical
  const m = medir(v.svg)
  const s = caja(m.grupos.get('ah-simbolo')!)
  const n = m.grupos.get('ah-nombre')!
  const [l1, l2] = [caja(n.slice(0, 10)), caja(n.slice(10))]
  // f a mano (P1): 1 línea mediría (8.000 + 300 + 4.000) × 30/700 = 527 px, f 0,57 < 0,6 -> 2 líneas; la más larga mide
  // 8.000 × 30/700 = 342,9 px y el ancho máximo de la vertical es 3 U -> f = 300 / 342,857 = 0,875
  const f = (3 * U) / (8000 * (30 / 700))
  cerca(f, 0.875, 'f calculado a mano', 1e-12)
  assert.equal(v.medidas.nombre!.lineas, 2)
  cerca(v.medidas.nombre!.f, f, 'factor de la salida', 1e-9)
  cerca(l1[2] - l1[0], 3 * U, 'ancho máximo de la vertical (3 U)')
  cerca(alto(l1), 0.3 * U * f, 'alto de mayúscula achicado')
  cerca(l1[1] - s[3], 0.3 * U, 'separación de tinta a tinta')
  cerca(centroX(l1), centroX(s), 'línea 1 centrada')
  cerca(centroX(l2), centroX(s), 'línea 2 centrada')
  cerca(l2[3] - l1[3], 1.7 * 0.3 * U * f, 'interlineado')
  cerca(alto(s), 0.8 * U, 'símbolo alto a 0,8')
})

test('nombres reales: el corto sin achicar y el largo en 2 líneas', () => {
  const corto = armarLogo(entrada('cuadrado', FX.nombres.corto))
  const largo = armarLogo(entrada('cuadrado', FX.nombres.largo))
  for (const v of ['horizontal', 'vertical'] as Variante[]) {
    assert.deepEqual(corto.variantes[v].medidas.nombre, { f: 1, lineas: 1 })
    assert.equal(largo.variantes[v].medidas.nombre!.lineas, 2)
  }
})

test('tagline largo: se achica hasta el ancho máximo, en 1 línea', () => {
  const t = sinteticos('A'.repeat(40), 700, 300, null) // 28000 unidades; cap 14 px -> 560 px > 400
  const r = armarLogo({ ...entrada('cuadrado'), tagline: t })
  const f = (4 * U) / (28000 * (14 / 700))
  cerca(r.variantes['horizontal-tagline'].medidas.tagline!.f, f, 'factor', 1e-9)
  const m = medir(r.variantes['horizontal-tagline'].svg)
  const tg = caja(m.grupos.get('ah-tagline')!)
  cerca(tg[2] - tg[0], 4 * U, 'ancho del tagline')
  cerca(alto(tg), 0.14 * U * f, 'alto achicado')
  cerca(tg[1] - caja(m.grupos.get('ah-nombre')!)[3], 0.1 * U, 'separación de tinta a tinta (tagline achicado)')
})

// ----- Sello con glifos sintéticos: posición exacta de cada glifo sobre la banda (decisiones 3 y 4 de Nacho). ----- //
const SELLO_AMPLIO = 'mayusculas-amplio'
const selloDe = (nombre: string, texto: string, w = 500) => ({ nombre: sinteticos(nombre, w, 300, SELLO_AMPLIO), texto: sinteticos(texto, w, 300, SELLO_AMPLIO) })
/** Los vértices de un glifo rectangular ya puesto en el sello, respecto del centro: [base izq., base der., tope der., tope izq.] */
function vertices(p: PathMedido, c: number): number[][] {
  return comandosD(p.d).filter(([cmd]) => cmd !== 'Z').map(([, a]) => [a[0] - c, a[1] - c])
}
const medio2 = (a: number[], b: number[]) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
const baseDe = (p: PathMedido, c: number) => { const v = vertices(p, c); return medio2(v[0], v[1]) }
const topeDe = (p: PathMedido, c: number) => { const v = vertices(p, c); return medio2(v[2], v[3]) }
const GRADOS = Math.PI / 180

/** Fórmula del área con signo (shoelace) sobre todos los puntos de un subpath, de control incluidos: el signo es el sentido de giro. */
function areaConSigno(d: string): number {
  const pts = comandosD(d).filter(([cmd]) => cmd !== 'Z').flatMap(([, a]) => a.reduce<number[][]>((acc, _, i) => (i % 2 === 0 ? [...acc, [a[i], a[i + 1]]] : acc), []))
  let area = 0
  pts.forEach((q, i) => {
    const r = pts[(i + 1) % pts.length]
    area += q[0] * r[1] - r[0] * q[1]
  })
  return area / 2
}

test('sello: el texto se centra por su tinta, no por el avance (un espacio final no corre el texto)', () => {
  const conEspacio = armarLogo({ ...entrada('cuadrado'), sello: selloDe('AAAA ', 'BBBB ') })
  const sin = armarLogo({ ...entrada('cuadrado'), sello: selloDe('AAAA', 'BBBB') })
  assert.ok(conEspacio.variantes.sello.medidas.sello!.nombre.f === 1 && sin.variantes.sello.medidas.sello!.nombre.f === 1)
  assert.equal(conEspacio.variantes.sello.svg.replaceAll(/data-ah-glifo="[^"]*"/g, ''), sin.variantes.sello.svg.replaceAll(/data-ah-glifo="[^"]*"/g, ''))
})

test('sello: el nombre en el arco de arriba (horario, tapas hacia afuera), centrado, con la mayúscula de 0,12 U en la banda', () => {
  const r = armarLogo({ ...entrada('cuadrado'), sello: selloDe('AAAA', 'BB') })
  const m = medir(r.variantes.sello.svg)
  const c = 1.46 * U
  const glifos = m.grupos.get('ah-sello')!.filter((p) => p.glifo === 'A')
  assert.equal(glifos.length, 4)
  const h = 0.12 * U
  const esc = h / 700
  const largo = 2000 * esc
  const rb = 0.9 * U - h / 2 // la mayúscula centrada en la banda de 0,6 a 1,2: base en 84 px, tope en 96
  glifos.forEach((p, i) => {
    const t = ((i * 500 + 250) * esc - largo / 2) / rb
    const base = baseDe(p, c)
    const tope = topeDe(p, c)
    cerca(base[0], rb * Math.sin(t), `glifo ${i}: base x`)
    cerca(base[1], -rb * Math.cos(t), `glifo ${i}: base y`)
    cerca(Math.hypot(...tope) - Math.hypot(...base), h, `glifo ${i}: el tope más lejos del centro que la base (tapa hacia afuera, 0,12 U)`)
  })
  // simétrico respecto de la vertical, y arriba
  cerca(vertices(glifos[0], c)[0][0], -vertices(glifos[3], c)[1][0], 'simetría en x')
  cerca(vertices(glifos[0], c)[0][1], vertices(glifos[3], c)[1][1], 'simetría en y')
  assert.ok(glifos.every((p) => baseDe(p, c)[1] < 0), 'el nombre está en la mitad de arriba')
})

test('sello: el texto del sello en el arco de abajo, DERECHO (de izquierda a derecha, tapas hacia el centro), centrado', () => {
  const r = armarLogo({ ...entrada('cuadrado'), sello: selloDe('AAAA', 'BBBB') })
  const m = medir(r.variantes.sello.svg)
  const c = 1.46 * U
  const glifos = m.grupos.get('ah-sello')!.filter((p) => p.glifo === 'B')
  assert.equal(glifos.length, 4)
  const h = 0.12 * U
  const esc = h / 700
  const largo = 2000 * esc
  const rb = 0.9 * U + h / 2 // la base mira hacia afuera en el arco de abajo: 96 px, y el tope en 84
  glifos.forEach((p, i) => {
    const s = (i * 500 + 250) * esc - largo / 2 // a la derecha del centro del texto
    const t = Math.PI - s / rb // las 6 menos el avance: antihorario
    const base = baseDe(p, c)
    const tope = topeDe(p, c)
    cerca(base[0], rb * Math.sin(t), `glifo ${i}: base x`)
    cerca(base[1], -rb * Math.cos(t), `glifo ${i}: base y`)
    cerca(Math.hypot(...base) - Math.hypot(...tope), h, `glifo ${i}: el tope más cerca del centro que la base (derecho, no cabeza abajo)`)
  })
  // se lee de izquierda a derecha: cada glifo está a la derecha del anterior
  const xs = glifos.map((p) => baseDe(p, c)[0])
  assert.ok(xs.every((x, i) => i === 0 || x > xs[i - 1]), `x crece: ${xs.join(', ')}`)
  assert.ok(xs[0] < 0 && xs[3] > 0 && glifos.every((p) => baseDe(p, c)[1] > 0), 'el texto está en la mitad de abajo, centrado')
  // derecho: en el centro del arco, de la base al tope se va hacia arriba de la pantalla (y negativa)
  for (const p of [glifos[1], glifos[2]]) assert.ok(topeDe(p, c)[1] - baseDe(p, c)[1] < -0.9 * h, 'la tapa apunta hacia arriba')
})

test('sello: un "·" de cada lado, a las 9 y a las 3 horas, sobre el centro de la banda y sin ser un glifo', () => {
  const r = armarLogo({ ...entrada('cuadrado'), sello: selloDe('AAAA', 'BBBB') })
  const m = medir(r.variantes.sello.svg)
  const c = 1.46 * U
  const puntos = m.grupos.get('ah-sello')!.slice(-2)
  assert.deepEqual(puntos.map((p) => p.glifo), [undefined, undefined])
  const derecha = puntos.find((p) => centroX(p.caja) > c)!
  const izquierda = puntos.find((p) => centroX(p.caja) < c)!
  assert.ok(derecha && izquierda, 'uno a cada lado')
  cerca(centroX(derecha.caja) - c, 0.9 * U, 'el de la derecha, a 90 px del centro')
  cerca(centroY(derecha.caja), c, 'el de la derecha, a la altura del centro (las 3)')
  cerca(c - centroX(izquierda.caja), 0.9 * U, 'el de la izquierda, a 90 px del centro')
  cerca(centroY(izquierda.caja), c, 'el de la izquierda, a la altura del centro (las 9)')
  for (const p of puntos) {
    cerca(p.caja[2] - p.caja[0], 0.3 * 0.12 * U, 'diámetro del punto = 0,3 del alto de mayúscula (0,12 U)', 0.05)
    cerca(p.caja[3] - p.caja[1], 0.3 * 0.12 * U, 'redondo', 0.05)
  }
})

for (const [que, mala] of [['el nombre', { nombre: 'minusculas-normal' }], ['el texto del sello', { texto: 'titulo-normal' }],
  ['el nombre en mayúsculas pero ajustado', { nombre: 'mayusculas-ajustado' }], ['el texto sin tratamiento', { texto: null }]] as const) {
  test(`decisión 4: el sello siempre en MAYÚSCULAS con espaciado amplio: ${que} con otro tratamiento es un error`, () => {
    const base = selloDe('AAAA', 'BBBB')
    const sello = {
      nombre: 'nombre' in mala ? { ...base.nombre, tratamiento: mala.nombre } : base.nombre,
      texto: 'texto' in mala ? { ...base.texto, tratamiento: mala.texto } : base.texto,
    }
    assert.throws(() => armarLogo({ ...entrada('cuadrado'), sello }), /sello.*mayusculas-amplio/)
  })
}

test('decisión 4: el sello va en mayúsculas con espaciado amplio sea cual sea el tratamiento del nombre', () => {
  const r = armarLogo(entrada('cuadrado', FX.nombres.musgo)) // "musgo" en minusculas-normal
  assert.equal(FX.nombres.musgo.tratamiento, 'minusculas-normal')
  assert.equal(FX.sello.nombre.tratamiento, 'mayusculas-amplio')
  assert.equal(FX.sello.texto.tratamiento, 'mayusculas-amplio')
  const m = medir(r.variantes.sello.svg)
  assert.equal(m.grupos.get('ah-sello')!.filter((p) => p.glifo !== undefined).map((p) => p.glifo).join(''), (FX.sello.nombre.texto + FX.sello.texto.texto).replaceAll(' ', ''))
  assert.equal(FX.sello.nombre.texto, FX.sello.nombre.texto.toUpperCase())
  assert.equal(FX.sello.texto.texto, FX.sello.texto.texto.toUpperCase())
})

test('sello: un texto que no entra en 150° se achica hasta entrar, arriba y abajo, medido sobre el SVG y centrado en la banda', () => {
  const largo = (n: number) => sinteticos('A'.repeat(n), 700, 300, SELLO_AMPLIO)
  const r = armarLogo({ ...entrada('cuadrado'), sello: { nombre: largo(24), texto: largo(30) } })
  const m = medir(r.variantes.sello.svg)
  const c = 1.46 * U
  const h0 = 0.12 * U
  const arco = 150 * GRADOS
  // A mano: la mayúscula achicada sigue centrada en la banda (centro 90 px), así que el radio de la base baja arriba y sube abajo:
  // arriba r = 90 - h f / 2 con arco = largo f / r; abajo r = 90 + h f / 2.
  const largo0 = (n: number) => 700 * n * (h0 / 700)
  const fArriba = (arco * 90) / (largo0(24) + (arco * h0) / 2)
  const fAbajo = (arco * 90) / (largo0(30) - (arco * h0) / 2)
  assert.ok(fArriba < 1 && fAbajo < 1, `f arriba ${fArriba}, abajo ${fAbajo}`)
  cerca(r.variantes.sello.medidas.sello!.nombre.f, fArriba, 'factor del nombre', 1e-9)
  cerca(r.variantes.sello.medidas.sello!.texto.f, fAbajo, 'factor del texto', 1e-9)
  const glifos = m.grupos.get('ah-sello')!.filter((p) => p.glifo === 'A')
  assert.equal(glifos.length, 54)
  const [arriba, abajo] = [glifos.slice(0, 24), glifos.slice(24)]
  for (const [lista, f, que, sentido] of [[arriba, fArriba, 'arriba', 1], [abajo, fAbajo, 'abajo', -1]] as const) {
    for (const p of lista) {
      const rb = Math.hypot(...baseDe(p, c))
      const rt = Math.hypot(...topeDe(p, c))
      cerca((rb + rt) / 2, 0.9 * U, `${que}: la mayúscula sigue centrada en la banda`, 0.05)
      cerca(sentido * (rt - rb), h0 * f, `${que}: la altura radial se achica con f`, 0.05)
    }
    // el arco total, MEDIDO POR LA LÍNEA DE BASE (los dos vértices de la base de cada glifo), en grados respecto de la vertical
    // (arriba o abajo): en el arco de abajo las tapas miran al centro y a esa altura el mismo texto abarca un ángulo apenas mayor
    const ang = (q: number[]) => Math.atan2(q[0], -sentido * q[1]) // 0 = arriba (o abajo)
    const angulos = lista.flatMap((p) => vertices(p, c).slice(0, 2).map(ang))
    const grados = (Math.max(...angulos) - Math.min(...angulos)) / GRADOS
    cerca(grados, 150, `${que}: arco total del texto`, 0.3)
    assert.ok(grados <= 150.3, `${que}: arco ${grados}°`)
    cerca(Math.max(...angulos) + Math.min(...angulos), 0, `${que}: centrado`, 1e-3)
  }
  const corto = armarLogo(entrada('cuadrado'))
  assert.ok(corto.variantes.sello.medidas.sello!.nombre.f <= 1 && corto.variantes.sello.medidas.sello!.texto.f <= 1)
})

// ----- Paridad con Python (editable.py): las 8 variantes de un símbolo, la salida actual. ----- //
test('modal-logo/tests/fixtures/logo_armado.json es la salida actual del armado (paridad con test_armado.py)', () => {
  const archivo = JSON.parse(readFileSync(new URL('../modal-logo/tests/fixtures/logo_armado.json', import.meta.url), 'utf8'))
  const actual = JSON.parse(paridad())
  assert.equal(archivo.variantes.length, 8)
  assert.deepEqual(archivo, actual, 'el fixture quedó viejo: correr node scripts/logo_armado_fixture.ts')
  for (const v of archivo.variantes) assert.deepEqual(svgEditable(v.svg, { fill: archivo.fill, topeNodos: archivo.tope_nodos }), [])
})

test('tagline con el nombre achicado: el 35 % es del alto de mayúscula sin achicar (PROVISIONAL)', () => {
  // nombre en 2 líneas y achicado (f 0,875 en la horizontal); el tagline real empieza con "H"
  const g = sinteticos('AAAAAAAAAA AAAAAAAAAA', 800, 300)
  const r = armarLogo(entrada('cuadrado', g))
  for (const [v, cap, sep] of [['horizontal-tagline', 0.4, 0.1], ['vertical-tagline', 0.3, 0.12]] as const) {
    assert.ok(r.variantes[v].medidas.nombre!.f < 1, v)
    const m = medir(r.variantes[v].svg)
    const n = m.grupos.get('ah-nombre')!
    const th = m.grupos.get('ah-tagline')![0]
    cerca(alto(th.caja), 0.35 * cap * U, `${v}: tagline al 35 % del nombre sin achicar`)
    cerca(caja(m.grupos.get('ah-tagline')!)[1] - caja(n.slice(10))[3], sep * U, `${v}: separación de tinta a tinta desde la última línea`)
  }
})

// ----- S3 + D1 (revisión de Gemini): las separaciones se miden de TINTA a TINTA. ----- //
// La tinta se mide por muestreo denso de las curvas (independiente de cajaD), con ±0,5 px de tolerancia.
function tintaDensa(d: string): Caja {
  const xs: number[] = []
  const ys: number[] = []
  const N = 1000
  let cx = 0
  let cy = 0
  let sx = 0
  let sy = 0
  let ctl: [number, number] | null = null
  let previo = ''
  const PASO: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2 }
  for (const [c, nums] of comandosD(d)) {
    if (c === 'Z') {
      cx = sx
      cy = sy
      ctl = null
      previo = c
      continue
    }
    for (let i = 0; i < nums.length; i += PASO[c]) {
      const a = nums.slice(i, i + PASO[c])
      if (c === 'M' || c === 'L' || c === 'H' || c === 'V') {
        const x = c === 'V' ? cx : a[0]
        const y = c === 'H' ? cy : c === 'V' ? a[0] : a[1]
        if (c === 'M' && i === 0) {
          sx = x
          sy = y
        }
        cx = x
        cy = y
        xs.push(x)
        ys.push(y)
        ctl = null
      } else if (c === 'C' || c === 'S') {
        const c1 = c === 'C' ? [a[0], a[1]] : ctl && (previo === 'C' || previo === 'S') ? [2 * cx - ctl[0], 2 * cy - ctl[1]] : [cx, cy]
        const c2 = c === 'C' ? [a[2], a[3]] : [a[0], a[1]]
        const fin = c === 'C' ? [a[4], a[5]] : [a[2], a[3]]
        for (let k = 0; k <= N; k += 1) {
          const t = k / N
          const u = 1 - t
          xs.push(u ** 3 * cx + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t ** 3 * fin[0])
          ys.push(u ** 3 * cy + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t ** 3 * fin[1])
        }
        ctl = [c2[0], c2[1]]
        cx = fin[0]
        cy = fin[1]
      } else {
        const q: number[] = c === 'Q' ? [a[0], a[1]] : ctl && (previo === 'Q' || previo === 'T') ? [2 * cx - ctl[0], 2 * cy - ctl[1]] : [cx, cy]
        const fin = c === 'Q' ? [a[2], a[3]] : [a[0], a[1]]
        for (let k = 0; k <= N; k += 1) {
          const t = k / N
          const u = 1 - t
          xs.push(u * u * cx + 2 * u * t * q[0] + t * t * fin[0])
          ys.push(u * u * cy + 2 * u * t * q[1] + t * t * fin[1])
        }
        ctl = [q[0], q[1]]
        cx = fin[0]
        cy = fin[1]
      }
      previo = c
    }
  }
  // con bucles: un símbolo tiene cientos de miles de muestras y el spread de Math.min desborda la pila
  const ext = (v: number[]): [number, number] => v.reduce<[number, number]>((m, x) => [Math.min(m[0], x), Math.max(m[1], x)], [Infinity, -Infinity])
  const [x0, x1] = ext(xs)
  const [y0, y1] = ext(ys)
  return [x0, y0, x1, y1]
}

function tinta(paths: PathMedido[]): Caja {
  const cs = paths.map((p) => tintaDensa(p.d))
  return [Math.min(...cs.map((c) => c[0])), Math.min(...cs.map((c) => c[1])),
    Math.max(...cs.map((c) => c[2])), Math.max(...cs.map((c) => c[3]))]
}

const MEDIO_PX = 0.5
const NOMBRES_S3 = ['medio', 'musgo', 'descendentes', 'largo'] as const

test('tintaDensa coincide con cajaD en una curva (el muestreo del test es independiente y correcto)', () => {
  const d = 'M0 0 C0 100 100 100 100 0 S200 -100 200 0 Q250 50 300 0 T400 0'
  const a = tintaDensa(d)
  const b = cajaD(d)
  for (let i = 0; i < 4; i += 1) cerca(a[i], b[i], 'caja ' + i, 0.01)
})

for (const caso of ['cuadrado', 'ancho', 'alto'] as const) {
  for (const clave of NOMBRES_S3) {
    test(`vertical con el símbolo ${caso} y el nombre ${clave}: a 0,3 del símbolo de tinta a tinta (virgulillas y sin ascendentes)`, () => {
      const m = medir(armarLogo(entrada(caso, FX.nombres[clave])).variantes.vertical.svg)
      const gap = tinta(m.grupos.get('ah-nombre')!)[1] - tinta(m.grupos.get('ah-simbolo')!)[3]
      cerca(gap, 0.3 * U, `separación real símbolo-nombre (${gap.toFixed(2)} px)`, MEDIO_PX)
    })

    test(`vertical-tagline con el símbolo ${caso} y el nombre ${clave}: tagline a 0,12 de la tinta del nombre (con descendentes)`, () => {
      const m = medir(armarLogo(entrada(caso, FX.nombres[clave])).variantes['vertical-tagline'].svg)
      const gap = tinta(m.grupos.get('ah-tagline')!)[1] - tinta(m.grupos.get('ah-nombre')!)[3]
      cerca(gap, 0.12 * U, `separación real nombre-tagline (${gap.toFixed(2)} px)`, MEDIO_PX)
    })

    test(`horizontal-tagline con el símbolo ${caso} y el nombre ${clave}: tagline a 0,1 de la tinta del nombre, sin pisarlo`, () => {
      const m = medir(armarLogo(entrada(caso, FX.nombres[clave])).variantes['horizontal-tagline'].svg)
      const gap = tinta(m.grupos.get('ah-tagline')!)[1] - tinta(m.grupos.get('ah-nombre')!)[3]
      cerca(gap, 0.1 * U, `separación real nombre-tagline (${gap.toFixed(2)} px)`, MEDIO_PX)
      assert.ok(gap > 0, 'la tinta del tagline no pisa la del nombre')
    })
  }
}

// ----- Decisión 2 de Nacho (30/11): horizontal con tagline, el bloque nombre + tagline centrado contra el símbolo. ----- //
// "Midiendo la tinta de los dos juntos": de la tinta de arriba del nombre (primera línea) a la de abajo del tagline.
for (const caso of ['cuadrado', 'alto'] as const) {
  for (const clave of NOMBRES_S3) {
    test(`decisión 2: horizontal-tagline con el símbolo ${caso} y el nombre ${clave}: la tinta de nombre + tagline centrada contra la del símbolo`, () => {
      const m = medir(armarLogo(entrada(caso, FX.nombres[clave])).variantes['horizontal-tagline'].svg)
      const bloque = tinta([...m.grupos.get('ah-nombre')!, ...m.grupos.get('ah-tagline')!])
      const simbolo = tinta(m.grupos.get('ah-simbolo')!)
      const dif = centroY(bloque) - centroY(simbolo)
      cerca(dif, 0, `el centro del bloque está a ${dif.toFixed(2)} px del centro del símbolo`, MEDIO_PX)
    })
  }
}

test('decisión 2: la horizontal sin tagline sigue centrando la banda de mayúscula (no cambia)', () => {
  const m = medir(armado('cuadrado').variantes.horizontal.svg)
  const h = primerH(m, 'ah-nombre')
  cerca(centroY(h.caja), centroY(tinta(m.grupos.get('ah-simbolo')!)), 'la H centrada contra el símbolo', MEDIO_PX)
})

test('decisión 2, caso abierto (plan_W6.md §14): con el símbolo ancho el nombre sigue sobre la base del símbolo (V5-N) hasta que Nacho elija', () => {
  const m = medir(armado('ancho').variantes['horizontal-tagline'].svg)
  cerca(primerH(m, 'ah-nombre').caja[3], tinta(m.grupos.get('ah-simbolo')!)[3], 'la base de la H sobre la base del símbolo', MEDIO_PX)
})

test('S3: en 2 líneas, la tinta de arriba que se mide es la de la PRIMERA línea (la segunda es más alta)', () => {
  // línea 1: 10 rectángulos de 700 de alto; línea 2: 10 de 1.000 (más altos): sus bordes de arriba son distintos
  const g = sinteticos('AAAAAAAAAA BBBBBBBBBB', 800, 300)
  let despues = false
  const glifos = g.glifos.map((x) => {
    if (x.d === null) {
      despues = true
      return x
    }
    return despues ? { ...x, d: rect(x.x, 800, 1000) } : x
  })
  const r = armarLogo(entrada('cuadrado', { ...g, glifos }))
  assert.equal(r.variantes.vertical.medidas.nombre!.lineas, 2)
  const m = medir(r.variantes.vertical.svg)
  const n = m.grupos.get('ah-nombre')!
  const [l1, l2] = [tinta(n.slice(0, 10)), tinta(n.slice(10))]
  const f = r.variantes.vertical.medidas.nombre!.f
  cerca(alto(l2) / alto(l1), 1000 / 700, 'la línea 2 es más alta', 1e-6)
  cerca(l1[1] - tinta(m.grupos.get('ah-simbolo')!)[3], 0.3 * U, 'la tinta de arriba de la línea 1 a 0,3 del símbolo', MEDIO_PX)
  assert.ok(f < 1)
})

test('decisión 3: los círculos del sello son una sola clave del JSON, "dos-finos": cualquier otro valor es un error, no se dibuja a medias', () => {
  assert.equal((PLANTILLAS as { circulos_sello?: string }).circulos_sello, 'dos-finos')
  assert.doesNotThrow(() => chequearCirculosSello('dos-finos'))
  for (const otro of ['ninguno', 'doble', 'uno', '', undefined, null, 0]) {
    assert.throws(() => chequearCirculosSello(otro), /círculos del sello.*no están implementados/, String(otro))
  }
  // armarLogo lee la clave: cambiarla en el JSON cambia lo que hace, sin tocar el código
  const plantillas = PLANTILLAS as { circulos_sello?: string }
  const original = plantillas.circulos_sello
  try {
    plantillas.circulos_sello = 'ninguno'
    assert.throws(() => armarLogo(entrada('cuadrado')), /círculos del sello/)
  } finally {
    plantillas.circulos_sello = original
  }
  assert.doesNotThrow(() => armarLogo(entrada('cuadrado')))
})

test('P2: masOscuro and masClaro need at least 2 colors and say so, not hand back the only one unchecked', () => {
  for (const f of [masOscuro, masClaro]) {
    assert.throws(() => f([]), /al menos 2 colores/)
    assert.throws(() => f(['#000000']), /al menos 2 colores/)
    assert.throws(() => f(['"/><script>']), /al menos 2 colores/, 'ni un color roto pasa de largo por ser el único')
  }
  assert.equal(masOscuro(['#808080', '#000000']), '#000000')
  assert.equal(masClaro(['#808080', '#FFFFFF']), '#FFFFFF')
})
