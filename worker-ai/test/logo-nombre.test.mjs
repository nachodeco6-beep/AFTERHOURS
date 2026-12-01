// src/logo-nombre.ts without the Worker (W6, step 12c): which role, pair and treatment each text asks /nombre for, read
// from `textos` of shared/ai/logo_plantillas.json, and how the 200 of /nombre is checked. Modal is a hand-written spy.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import PLANTILLAS from '../../shared/ai/logo_plantillas.json' with { type: 'json' }
import { armarPedidos, nombreSettings, planDeTextos, leerContornos, NOMBRE_LLAMADAS, NOMBRE_HOLD_MARGIN_MS } from '../src/logo-nombre.ts'
import { LOGO } from './support/logo.mjs'
import { MODAL_KEY, MODAL_SECRET, nombreModal, NOMBRE_URL } from './support/modal.mjs'

const PARES = { titular: 2, texto: 33 }

test('the plan of the repo JSON: the name with the brief treatment, the tagline in the text font as it comes, the seal ALWAYS in mayusculas-amplio', () => {
  const plan = planDeTextos(PLANTILLAS.textos)
  assert.deepEqual(plan, {
    nombre: { tipografia: 'titular', tratamiento: 'brief' },
    tagline: { tipografia: 'texto', tratamiento: null },
    // Nacho (30/11): the seal with the headline font, in capitals with wide spacing, whatever the treatment of the name
    sello_nombre: { tipografia: 'titular', tratamiento: 'mayusculas-amplio' },
    sello: { tipografia: 'titular', tratamiento: 'mayusculas-amplio' },
  })
})

test('the requests: the text of each role is the brief signed text, the pair depends on the font, the treatment on the box', () => {
  const pedidos = armarPedidos(planDeTextos(PLANTILLAS.textos), LOGO, PARES)
  assert.deepEqual(
    pedidos.map((p) => p.rol),
    ['nombre', 'tagline', 'sello_nombre', 'sello'],
  )
  assert.deepEqual(pedidos[0].body, { par: 2, texto: LOGO.brand_name, rol: 'titular', tratamiento: LOGO.tratamiento_texto })
  assert.deepEqual(pedidos[1].body, { par: 33, texto: LOGO.tagline, rol: 'texto' })
  assert.ok(!('tratamiento' in pedidos[1].body))
  assert.deepEqual(pedidos[2].body, { par: 2, texto: LOGO.brand_name, rol: 'titular', tratamiento: 'mayusculas-amplio' })
  assert.deepEqual(pedidos[3].body, { par: 2, texto: LOGO.texto_sello, rol: 'titular', tratamiento: 'mayusculas-amplio' })
})

test('the seal is in mayusculas-amplio whatever the treatment of the brief (decision 4 of Nacho, 30/11)', () => {
  for (const tratamiento_texto of ['minusculas-normal', 'titulo-ajustado', 'mayusculas-ajustado', 'mayusculas-amplio']) {
    const pedidos = armarPedidos(planDeTextos(PLANTILLAS.textos), { ...LOGO, tratamiento_texto }, PARES)
    assert.equal(pedidos[0].body.tratamiento, tratamiento_texto, 'el nombre sí sigue al brief')
    for (const i of [2, 3]) assert.equal(pedidos[i].body.tratamiento, 'mayusculas-amplio', `${tratamiento_texto}: ${pedidos[i].rol}`)
  }
})

test('changing one line of `textos` changes the request: the seal in the text font keeps its treatment', () => {
  const textos = { ...PLANTILLAS.textos, sello: { tipografia: 'texto', caja: 'tratamiento', espaciado: 'tratamiento' } }
  const sello = armarPedidos(planDeTextos(textos), LOGO, PARES)[3]
  assert.deepEqual(sello.body, { par: 33, texto: LOGO.texto_sello, rol: 'texto', tratamiento: LOGO.tratamiento_texto })
  const otro = { ...PLANTILLAS.textos, tagline: { tipografia: 'titular', caja: 'tratamiento', espaciado: 'tratamiento' } }
  assert.deepEqual(armarPedidos(planDeTextos(otro), LOGO, PARES)[1].body, { par: 2, texto: LOGO.tagline, rol: 'titular', tratamiento: LOGO.tratamiento_texto })
  const fijo = { ...PLANTILLAS.textos, tagline: { tipografia: 'texto', caja: 'minusculas', espaciado: 'ajustado' } }
  assert.deepEqual(armarPedidos(planDeTextos(fijo), LOGO, PARES)[1].body, { par: 33, texto: LOGO.tagline, rol: 'texto', tratamiento: 'minusculas-ajustado' })
})

test('a `textos` that /nombre cannot honor is refused (our configuration error), not guessed', () => {
  const malos = {
    'titular sin caja': { ...PLANTILLAS.textos, nombre: { tipografia: 'titular', caja: 'como_viene', espaciado: 'normal' } },
    'caja con espaciado normal': { ...PLANTILLAS.textos, tagline: { tipografia: 'texto', caja: 'tratamiento', espaciado: 'normal' } },
    'como viene con espaciado del tratamiento': { ...PLANTILLAS.textos, tagline: { tipografia: 'texto', caja: 'como_viene', espaciado: 'tratamiento' } },
    'tipografia desconocida': { ...PLANTILLAS.textos, tagline: { tipografia: 'display', caja: 'como_viene', espaciado: 'normal' } },
    'caja desconocida': { ...PLANTILLAS.textos, tagline: { tipografia: 'texto', caja: 'inventada', espaciado: 'normal' } },
    'espaciado desconocido en una caja fija': { ...PLANTILLAS.textos, sello: { tipografia: 'titular', caja: 'mayusculas', espaciado: 'enorme' } },
    'minusculas amplio no es de los 7': { ...PLANTILLAS.textos, sello: { tipografia: 'titular', caja: 'minusculas', espaciado: 'amplio' } },
    'titulo amplio no es de los 7': { ...PLANTILLAS.textos, sello: { tipografia: 'titular', caja: 'titulo', espaciado: 'amplio' } },
    'caja fija con el espaciado del tratamiento': { ...PLANTILLAS.textos, sello: { tipografia: 'titular', caja: 'mayusculas', espaciado: 'tratamiento' } },
    'sin sello': { nombre: PLANTILLAS.textos.nombre, tagline: PLANTILLAS.textos.tagline, sello_nombre: PLANTILLAS.textos.sello_nombre },
    'sin sello_nombre': { nombre: PLANTILLAS.textos.nombre, tagline: PLANTILLAS.textos.tagline, sello: PLANTILLAS.textos.sello },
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

test('the constants: 4 calls per request and a 5 s margin for the hold', () => {
  assert.equal(NOMBRE_LLAMADAS, 4)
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
  // con el tratamiento que se pidió: una respuesta con otro no sirve (el sello va siempre en mayusculas-amplio)
  const amplio = nombreModal('titular', 'HOLA', 'mayusculas-amplio')
  assert.equal(leerContornos(amplio, 'titular', 'mayusculas-amplio').tratamiento, 'mayusculas-amplio')
  assert.equal(leerContornos(amplio, 'titular', 'mayusculas-normal'), null, 'otro tratamiento que el pedido')
  assert.equal(leerContornos(amplio, 'titular', null), null, 'se pidió "como viene" y vino un tratamiento')
  assert.equal(leerContornos(nombreModal('texto', 'Hola', null), 'texto', null).tratamiento, null)
  assert.equal(leerContornos(null, 'texto'), null)
})
