// src/logo-nombre.ts without the Worker (W6, step 12c): which role, pair and treatment each text asks /nombre for, read
// from `textos` of shared/ai/logo_plantillas.json, and how the 200 of /nombre is checked. Modal is a hand-written spy.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import PLANTILLAS from '../../shared/ai/logo_plantillas.json' with { type: 'json' }
import { armarPedidos, nombreSettings, planDeTextos, leerContornos, NOMBRE_LLAMADAS, NOMBRE_HOLD_MARGIN_MS } from '../src/logo-nombre.ts'
import { LOGO } from './support/logo.mjs'
import { MODAL_KEY, MODAL_SECRET, nombreModal, NOMBRE_URL } from './support/modal.mjs'

const PARES = { titular: 2, texto: 33 }

test('the plan of the repo JSON: nombre and sello in the headline font with the treatment, tagline in the text font as it comes', () => {
  const plan = planDeTextos(PLANTILLAS.textos)
  assert.deepEqual(plan, {
    nombre: { tipografia: 'titular', conTratamiento: true },
    tagline: { tipografia: 'texto', conTratamiento: false },
    sello: { tipografia: 'titular', conTratamiento: true },
  })
})

test('the requests: the text of each role is the brief signed text, the pair depends on the font, the treatment on the box', () => {
  const pedidos = armarPedidos(planDeTextos(PLANTILLAS.textos), LOGO, PARES)
  assert.deepEqual(
    pedidos.map((p) => p.rol),
    ['nombre', 'tagline', 'sello'],
  )
  assert.deepEqual(pedidos[0].body, { par: 2, texto: LOGO.brand_name, rol: 'titular', tratamiento: LOGO.tratamiento_texto })
  assert.deepEqual(pedidos[1].body, { par: 33, texto: LOGO.tagline, rol: 'texto' })
  assert.ok(!('tratamiento' in pedidos[1].body))
  assert.deepEqual(pedidos[2].body, { par: 2, texto: LOGO.texto_sello, rol: 'titular', tratamiento: LOGO.tratamiento_texto })
})

test('changing one line of `textos` changes the request: the seal in the text font keeps its treatment', () => {
  const textos = { ...PLANTILLAS.textos, sello: { tipografia: 'texto', caja: 'tratamiento', espaciado: 'tratamiento' } }
  const sello = armarPedidos(planDeTextos(textos), LOGO, PARES)[2]
  assert.deepEqual(sello.body, { par: 33, texto: LOGO.texto_sello, rol: 'texto', tratamiento: LOGO.tratamiento_texto })
  const otro = { ...PLANTILLAS.textos, tagline: { tipografia: 'titular', caja: 'tratamiento', espaciado: 'tratamiento' } }
  assert.deepEqual(armarPedidos(planDeTextos(otro), LOGO, PARES)[1].body, { par: 2, texto: LOGO.tagline, rol: 'titular', tratamiento: LOGO.tratamiento_texto })
})

test('a `textos` that /nombre cannot honor is refused (our configuration error), not guessed', () => {
  const malos = {
    'titular sin caja': { ...PLANTILLAS.textos, nombre: { tipografia: 'titular', caja: 'como_viene', espaciado: 'normal' } },
    'caja con espaciado normal': { ...PLANTILLAS.textos, tagline: { tipografia: 'texto', caja: 'tratamiento', espaciado: 'normal' } },
    'como viene con espaciado del tratamiento': { ...PLANTILLAS.textos, tagline: { tipografia: 'texto', caja: 'como_viene', espaciado: 'tratamiento' } },
    'tipografia desconocida': { ...PLANTILLAS.textos, tagline: { tipografia: 'display', caja: 'como_viene', espaciado: 'normal' } },
    'caja desconocida': { ...PLANTILLAS.textos, tagline: { tipografia: 'texto', caja: 'mayusculas', espaciado: 'normal' } },
    'sin sello': { nombre: PLANTILLAS.textos.nombre, tagline: PLANTILLAS.textos.tagline },
    'rol de más': { ...PLANTILLAS.textos, firma: PLANTILLAS.textos.tagline },
    nulo: null,
    'un rol que no es objeto': { ...PLANTILLAS.textos, sello: 'titular' },
  }
  for (const [name, textos] of Object.entries(malos)) assert.throws(() => planDeTextos(textos), Error, name)
})

test('the settings: the URL has to be https without query, the keys come from MODAL_KEY and MODAL_SECRET, the numbers are positive', () => {
  const env = { MODAL_NOMBRE_URL: NOMBRE_URL, MODAL_KEY, MODAL_SECRET, NOMBRE_TIMEOUT_BUDGET_MS: '15000' }
  assert.deepEqual(nombreSettings(env), { modalUrl: NOMBRE_URL, modalKey: MODAL_KEY, modalSecret: MODAL_SECRET, budgetMs: 15000 })
  assert.deepEqual(nombreSettings({ ...env, MODAL_NOMBRE_URL: 'http://x.modal.run' }), { missing: ['MODAL_NOMBRE_URL'] })
  assert.deepEqual(nombreSettings({ ...env, NOMBRE_TIMEOUT_BUDGET_MS: '0' }), { missing: ['NOMBRE_TIMEOUT_BUDGET_MS'] })
  assert.deepEqual(nombreSettings({}), { missing: ['MODAL_NOMBRE_URL', 'MODAL_KEY', 'MODAL_SECRET', 'NOMBRE_TIMEOUT_BUDGET_MS'] })
})

test('the constants: 3 calls per request and a 5 s margin for the hold', () => {
  assert.equal(NOMBRE_LLAMADAS, 3)
  assert.equal(NOMBRE_HOLD_MARGIN_MS, 5000)
})

test('leerContornos keeps the fields armarLogo uses and refuses what it cannot use', () => {
  const ok = leerContornos(nombreModal('texto', 'Hola', null), 'texto')
  assert.deepEqual(Object.keys(ok).sort(), ['fill_rule', 'glifos', 'metricas', 'texto', 'tratamiento', 'unidades_em'])
  assert.equal(leerContornos(nombreModal('titular', 'Hola', 'titulo-normal'), 'titular').tratamiento, 'titulo-normal')
  const rota = (extra, rol = 'texto') => leerContornos(nombreModal(rol, 'Hola', null, extra), rol)
  assert.equal(rota({ glifos: [] }), null)
  assert.equal(rota({ unidades_em: 999 }), null)
  assert.equal(rota({ texto: 7 }), null)
  assert.equal(rota({ tratamiento: 'amplio' }), null, 'un tratamiento que no es de los 7')
  assert.equal(rota({ metricas: { alto_mayuscula: 0, avance: 900 } }), null)
  assert.equal(rota({ glifos: Array.from({ length: 201 }, () => ({ texto: 'a', x: 0, avance: 1, d: 'M0 0Z' })) }), null, 'más de 200 glifos')
  assert.equal(rota({ glifos: [{ texto: 'a', x: 0, avance: 1, d: 'M'.padEnd(100_001, '0') }] }), null, 'un d de más de 100 000 caracteres')
  assert.equal(leerContornos(nombreModal('titular', 'Hola', null), 'texto'), null, 'respondió con otro rol')
  assert.equal(leerContornos(null, 'texto'), null)
})
