// W6, paso 5: paridad TS = Python sobre los símbolos reales de L0. Normaliza en TS los 137 SVG de vtracer de L0 y los
// 15 simplificados del paso 4 y compara el sha256 de cada salida con el que escribió Python
// (resultados/w6/paso5/editable.jsonl, de afterhours-ai/scripts/w6_paso5_editable.py). También pide las mismas
// violaciones. Los datos viven en el laboratorio, fuera de este repo: sin él, el test queda como skipped.
// Los del paso 4 se regeneraron en el paso 4b-2 (objetivo 300 con margen 330, IoU a 128 px): eran 12 y son 15.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { normalizarSimbolo, svgEditable } from '../src/lib/svgEditable.ts'

const WEB = fileURLToPath(new URL('../', import.meta.url))
const WORKSPACE = resolve(WEB, '../..')
const EDITABLE = join(WORKSPACE, 'resultados/w6/paso5/editable.jsonl')
const VECTOR = join(WORKSPACE, 'resultados/l0/vector')
const PASO4 = join(WORKSPACE, 'resultados/w6/paso4/svg')
const skip = existsSync(EDITABLE) && existsSync(VECTOR) ? false : 'el laboratorio (resultados/) no está en esta compu'

interface Fila { conjunto: string; simbolo: string; caso: string; dhash: string; violaciones: string[]; sha256: string }
interface Vector { simbolo: string; sin_simbolo: boolean; svg: string }

function jsonl<T>(path: string): T[] {
  return readFileSync(path, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as T)
}

test('TS normaliza los 137 de L0 y los 15 del paso 4 igual que Python, byte a byte', { skip }, () => {
  const filas = jsonl<Fila>(EDITABLE)
  const vector = new Map(jsonl<Vector>(join(VECTOR, 'vector.jsonl')).map((v) => [v.simbolo, v]))
  assert.equal(filas.filter((f) => f.conjunto === 'l0').length, 137)
  assert.equal(filas.filter((f) => f.conjunto === 'paso4').length, 15)
  for (const f of filas) {
    const ruta = f.conjunto === 'l0'
      ? join(VECTOR, vector.get(f.simbolo)!.svg)
      : join(PASO4, `${f.simbolo.replace('/', '__')}.svg`)
    const salida = normalizarSimbolo(readFileSync(ruta, 'utf8'), { caso: f.caso, dhash: f.dhash, textura: 'clean' })
    assert.equal(createHash('sha256').update(salida, 'utf8').digest('hex'), f.sha256, f.simbolo)
    const tope = f.conjunto === 'paso4' ? 330 : null
    assert.deepEqual(svgEditable(salida, { fill: '#000000', topeNodos: tope }), f.violaciones, f.simbolo)
  }
})
