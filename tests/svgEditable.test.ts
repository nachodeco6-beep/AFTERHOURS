// W6, paso 5: src/lib/svgEditable.ts contra el fixture que comparte con modal-logo/tests/test_editable.py (Python).
// Los dos tienen que dar exactamente las mismas violaciones, los mismos números y el mismo SVG normalizado.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  contarNodos, moverD, normalizarSimbolo, numero, svgEditable, TEXTURAS, type OpcionesNormalizar,
} from '../src/lib/svgEditable.ts'

interface Caso { nombre: string; reemplazos: [string, string][]; opciones: Record<string, unknown>; violaciones: string[] }
interface Entero { nombre: string; svg: string; opciones: Record<string, unknown>; violaciones: string[] }
interface Norm { nombre: string; entrada: string; opciones: Record<string, unknown>; salida?: string }
interface Fixture {
  base: string
  casos: Caso[]
  enteros: Entero[]
  normalizar: Norm[]
  errores_normalizar: Norm[]
  numeros: [number, string][]
}

const FIXTURE: Fixture = JSON.parse(
  readFileSync(new URL('../modal-logo/tests/fixtures/svg_editable.json', import.meta.url), 'utf8'),
)

function aplicar(base: string, reemplazos: [string, string][]): string {
  for (const [buscar, reemplazar] of reemplazos) {
    const veces = base.split(buscar).length - 1
    assert.equal(veces, 1, `\`${buscar}\` aparece ${veces} veces en la base`)
    base = base.replace(buscar, () => reemplazar)
  }
  return base
}

function opciones(o: Record<string, unknown>) {
  return { fill: (o.fill as string | undefined) ?? null, topeNodos: (o.tope_nodos as number | undefined) ?? null }
}

function normOpciones(o: Record<string, unknown>): OpcionesNormalizar {
  return o as unknown as OpcionesNormalizar
}

test('casos del fixture: las mismas violaciones que Python', () => {
  assert.ok(FIXTURE.casos.length >= 80)
  for (const caso of FIXTURE.casos) {
    const svg = aplicar(FIXTURE.base, caso.reemplazos)
    assert.deepEqual(svgEditable(svg, opciones(caso.opciones)), caso.violaciones, caso.nombre)
  }
})

test('documentos enteros del fixture', () => {
  for (const caso of FIXTURE.enteros) {
    assert.deepEqual(svgEditable(caso.svg, opciones(caso.opciones)), caso.violaciones, caso.nombre)
  }
})

test('cada regla del plan hace fallar el chequeo (transform, image, text, id repetido, fill, textura)', () => {
  const porNombre = new Map(FIXTURE.casos.map((c) => [c.nombre, c]))
  for (const nombre of ['transform en el path', 'image', 'text', 'id repetido', 'fill distinto del esperado',
    'sin textura', 'textura dirty']) {
    const caso = porNombre.get(nombre)!
    assert.notDeepEqual(svgEditable(aplicar(FIXTURE.base, caso.reemplazos), opciones(caso.opciones)), [], nombre)
  }
})

test('números: 2 decimales, mitad lejos del cero, sin ceros finales ni -0', () => {
  for (const [valor, esperado] of FIXTURE.numeros) assert.equal(numero(valor), esperado, String(valor))
})

test('normalizar da el SVG del fixture byte a byte', () => {
  for (const caso of FIXTURE.normalizar) {
    const salida = normalizarSimbolo(caso.entrada, normOpciones(caso.opciones))
    assert.equal(salida, caso.salida, caso.nombre)
    assert.deepEqual(svgEditable(salida), [], caso.nombre)
  }
})

test('normalizar rechaza lo que no es la salida de vtracer o le faltan datos', () => {
  for (const caso of FIXTURE.errores_normalizar) {
    assert.throws(() => normalizarSimbolo(caso.entrada, normOpciones(caso.opciones)), caso.nombre)
  }
})

test('contarNodos y moverD como en Python', () => {
  assert.equal(contarNodos('M0 0 C1 1 2 2 3 3 4 4 5 5 6 6 Z'), 3)
  assert.equal(contarNodos('M0 0 L1 1 Z M2 2 L3 3 Z'), 4)
  assert.throws(() => contarNodos('M0 0 C1 1 2 2'))
  assert.equal(moverD('M0 0 H5 V3 C1 1 2 2 3.125 3 Z', 1, -1), 'M1 -1 H6 V2 C2 0 3 1 4.13 2 Z')
  assert.throws(() => moverD('M0 0 l1 1', 0, 0))
})

test('textura: solo clean y rough', () => {
  assert.deepEqual([...TEXTURAS], ['clean', 'rough'])
})
