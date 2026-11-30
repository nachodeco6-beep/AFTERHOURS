// W6, paso 11: fixture de paridad TS -> Python del armado del logo.
//
//   node scripts/logo_armado_fixture.ts
//
// Arma las 8 variantes de un símbolo real de L0 (tests/fixtures/logo_armado_entrada.json, el cuadrado con el nombre
// medio) y las escribe en modal-logo/tests/fixtures/logo_armado.json. modal-logo/tests/test_armado.py exige que pasen
// editable.svg_editable (Python) y tests/logoArmado.test.ts exige que el archivo sea la salida actual byte a byte, así
// que no puede quedar viejo: si cambia el armado, se corre este script.
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { armarLogo, VARIANTES, type EntradaArmado } from '../src/lib/logoArmado.ts'

const ENTRADA = new URL('../tests/fixtures/logo_armado_entrada.json', import.meta.url)
const SALIDA = new URL('../modal-logo/tests/fixtures/logo_armado.json', import.meta.url)
const PALETA = ['#F1F0E8', '#090909', '#C7FF3D', '#2A2A28', '#8F8E87'] // after-hours (catálogo)

export function paridad(): string {
  const fx = JSON.parse(readFileSync(ENTRADA, 'utf8'))
  const simbolo = fx.simbolos.find((s: { caso: string }) => s.caso === 'cuadrado')
  const entrada: EntradaArmado = {
    simbolo, nombre: fx.nombres.medio, tagline: fx.tagline, sello: fx.sello, colores: PALETA,
    titulo: fx.nombres.medio.texto, topeNodos: 330,
  }
  const r = armarLogo(entrada)
  const datos = {
    nota: 'Generado por scripts/logo_armado_fixture.ts (W6, paso 11). No editar a mano.',
    simbolo: simbolo.id,
    fill: r.color,
    tope_nodos: 330,
    variantes: VARIANTES.map((v) => ({ variante: v, svg: r.variantes[v].svg })),
  }
  return JSON.stringify(datos, null, 1) + '\n'
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const texto = paridad()
  writeFileSync(SALIDA, texto, 'utf8')
  console.log(`escrito modal-logo/tests/fixtures/logo_armado.json (${Buffer.byteLength(texto)} bytes)`)
}
