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
  armarLogo, cajaD, comandosD, contraste, cortarNombre, masClaro, masOscuro, PLANTILLAS, reglasDe, tipografiaDe,
  transformarD, VARIANTES, type Caja, type EntradaArmado, type Glifo, type Glifos, type LogoArmado, type Variante,
} from '../src/lib/logoArmado.ts'
import { leerXml, svgEditable, type Nodo } from '../src/lib/svgEditable.ts'
import { paridad } from '../scripts/logo_armado_fixture.ts'

const U = 100
const TOL = 0.01 * U
const PALETA = ['#F1F0E8', '#090909', '#C7FF3D', '#2A2A28', '#8F8E87'] // after-hours (catálogo)

interface Fixture {
  simbolos: { id: string; caso: 'cuadrado' | 'ancho' | 'alto'; svg: string; chica: { '16': { svg: string }; '32': { svg: string } } }[]
  nombres: Record<'corto' | 'medio' | 'largo', Glifos>
  tagline: Glifos
  sello: Glifos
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
  assert.deepEqual(p.sello, { diametro: 2.4, circulo_interno: 1.2, alto_mayuscula: 0.18, radio_base: 0.81, arco_max_grados: 300 })
  assert.deepEqual(p.chica, { lados: [16, 32], aire: 0 })
  assert.equal(tipografiaDe('nombre'), 'titular')
  assert.equal(tipografiaDe('tagline'), 'texto')
  assert.equal(tipografiaDe('sello'), 'titular')
  assert.equal(p.textos.tagline.caja, 'como_viene')
})

test('reglasDe: cada variante con sus reglas, los números puestos y la fuente', () => {
  for (const v of VARIANTES) {
    const reglas = reglasDe(v)
    assert.ok(reglas.length > 0, v)
    for (const r of reglas) {
      assert.doesNotMatch(r.texto, /[{}]/, `${v}: ${r.texto}`)
      assert.ok(r.fuente.startsWith('V5-N') || r.fuente.startsWith('PROVISIONAL'), r.fuente)
      assert.equal(r.claude, r.fuente.includes('Claude'))
    }
  }
  const v = reglasDe('vertical').map((r) => r.texto)
  assert.ok(v.includes('Símbolo alto: el símbolo baja a 0.8; la separación y el nombre no cambian.'), v.join('\n'))
  assert.ok(reglasDe('horizontal-tagline').some((r) => r.texto.includes('0.35 del alto de mayúscula del nombre') && !r.claude))
  assert.ok(reglasDe('sello').some((r) => r.texto.startsWith('Sin círculos dibujados') && r.claude))
  assert.ok(reglasDe('isotipo-16').every((r) => r.claude))
  assert.ok(reglasDe('horizontal').some((r) => r.texto.startsWith('Aire de 0.25') && r.claude))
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
    cerca(th.caja[1] - h.caja[3], 0.1 * U, 'tagline 0,1 debajo de la línea de base')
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
    cerca(h.caja[1] - s[3], 0.3 * U, 'separación (no se achica con el símbolo alto)')
    cerca(centroX(n), centroX(s), 'nombre centrado')
  })

  test(`vertical-tagline con el símbolo ${caso}: V5-N`, () => {
    const m = medir(armado(caso).variantes['vertical-tagline'].svg)
    const s = caja(m.grupos.get('ah-simbolo')!)
    const h = primerH(m, 'ah-nombre')
    const t = m.grupos.get('ah-tagline')!
    cerca(alto(t[0].caja), 0.35 * 0.3 * U, 'tagline al 35 % del alto de mayúscula')
    cerca(t[0].caja[1] - h.caja[3], 0.12 * U, 'tagline 0,12 debajo')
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

  test(`sello con el símbolo ${caso}: diámetro 2,4, círculo interno 1,2 y anillo`, () => {
    const m = medir(armado(caso).variantes.sello.svg)
    cerca(m.vb[0], 2.9 * U, 'ancho (2,4 + aire)')
    cerca(m.vb[1], 2.9 * U, 'alto (2,4 + aire)')
    const c = 1.45 * U
    const s = caja(m.grupos.get('ah-simbolo')!)
    cerca(centroX(s), c, 'símbolo centrado (x)')
    cerca(centroY(s), c, 'símbolo centrado (y)')
    cerca(Math.hypot(s[2] - s[0], s[3] - s[1]), 1.2 * U, 'diagonal del símbolo = círculo interno')
    const radios = (p: PathMedido) => comandosD(p.d).flatMap(([cmd, nums]) => {
      const r: number[] = []
      if (cmd === 'Z') return r
      for (let i = 0; i < nums.length; i += 2) r.push(Math.hypot(nums[i] - c, nums[i + 1] - c))
      return r
    })
    for (const p of m.grupos.get('ah-sello')!) {
      for (const r of radios(p)) assert.ok(r >= 0.6 * U - TOL && r <= 1.2 * U + TOL, `${p.id}: radio ${r}`)
    }
    const h = primerH(m, 'ah-sello')
    const rh = radios(h)
    cerca(Math.min(...rh), 0.81 * U, 'línea de base del anillo')
    cerca(Math.max(...rh), (0.81 + 0.18) * U, 'mayúscula del anillo')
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
  const f = v.medidas.nombre!.f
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
  cerca(tg[1] - primerH(m, 'ah-nombre').caja[3], 0.1 * U, 'separación medida a la mayúscula achicada')
})

// ----- Sello con glifos sintéticos: posición exacta de cada glifo sobre el anillo. ----- //
test('sello: cada glifo centrado en su ángulo, base en el radio 0,81 y el texto centrado arriba', () => {
  const g = sinteticos('AAAA', 500)
  const r = armarLogo({ ...entrada('cuadrado'), sello: g })
  const m = medir(r.variantes.sello.svg)
  const c = 1.45 * U
  const esc = (0.18 * U) / 700
  const largo = 2000 * esc
  const rb = 0.81 * U
  const n = m.grupos.get('ah-sello')!
  assert.equal(n.length, 4)
  n.forEach((p, i) => {
    const t = ((i * 500 + 250) * esc - largo / 2) / rb
    // el centro de la base del glifo cae en C + rb (sin t, -cos t)
    const pts = comandosD(p.d).filter(([cmd]) => cmd !== 'Z').map(([, a]) => [a[0], a[1]])
    const base = [pts[0], pts[1]] // M y primer L: la base del rectángulo
    const medio = [(base[0][0] + base[1][0]) / 2, (base[0][1] + base[1][1]) / 2]
    cerca(medio[0], c + rb * Math.sin(t), `glifo ${i} x`)
    cerca(medio[1], c - rb * Math.cos(t), `glifo ${i} y`)
  })
  // simétrico respecto de la vertical: el primero y el último, espejados
  const p0 = comandosD(n[0].d)[0][1]
  const p3 = comandosD(n[3].d)[1][1]
  cerca(p0[0] - c, -(p3[0] - c), 'simetría en x')
  cerca(p0[1], p3[1], 'simetría en y')
})

test('sello: un texto que pasa de 300° se achica hasta entrar', () => {
  const g = sinteticos('A'.repeat(24), 700) // 16800 unidades; esc 18/700 -> 432 px de arco; 300° a 81 px = 424,1
  const r = armarLogo({ ...entrada('cuadrado'), sello: g })
  const arco = (300 * Math.PI) / 180 * 0.81 * U
  const f = arco / (16800 * (0.18 * U / 700))
  assert.ok(f < 1)
  cerca(r.variantes.sello.medidas.sello!.f, f, 'factor', 1e-9)
  const corto = armarLogo(entrada('cuadrado'))
  assert.equal(corto.variantes.sello.medidas.sello!.f, 1)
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
    cerca(th.caja[1] - caja(n.slice(10))[3], sep * U, `${v}: separación desde la última línea`)
  }
})
