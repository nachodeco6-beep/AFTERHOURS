// Tests for one logo (W6, step 9, src/logo.ts): grid -> /procesar -> second grid if needed -> up to 4 options.
// Every answer here is SIMULATED: the `ai` binding and `fetch` are spies written by hand (test/support/modal.mjs), and
// neither the images nor the options are the output of a model or of /procesar. The real calls are step 12b.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildLogoPrompt } from '../src/logo-prompt.ts'
import {
  generarLogo,
  hamming,
  LOGO_MAX_GRILLAS,
  LOGO_MAX_LLAMADAS_IMAGEN,
  LOGO_MAX_OPCIONES,
  logoSettings,
  mismoModelo,
  UMBRAL_REPETIDA,
} from '../src/logo.ts'
import { LOGO } from './support/logo.mjs'
import {
  DH,
  descartada,
  entregable,
  GENERAR_URL,
  generado,
  IMAGEN_MODAL,
  IMAGEN_WAI,
  MODAL_KEY,
  MODAL_SECRET,
  procesado,
  PROCESAR_URL,
} from './support/modal.mjs'

const SCHNELL_WAI = '@cf/black-forest-labs/flux-1-schnell'
const SCHNELL_MODAL = 'black-forest-labs/FLUX.1-schnell'
const ENV = Object.freeze({
  LOGO_MODELO_SIMPLE: SCHNELL_WAI,
  LOGO_MODELO_DETALLADO: SCHNELL_WAI,
  LOGO_WAI_TIMEOUT_MS: '200',
  MODAL_GENERAR_URL: GENERAR_URL,
  MODAL_PROCESAR_URL: PROCESAR_URL,
  MODAL_KEY,
  MODAL_SECRET,
  LOGO_MIN_OPCIONES: '3',
  LOGO_MIN_SEGUNDA_MS: '100',
  LOGO_TIMEOUT_BUDGET_MS: '5000',
  LOGO_MODELO_MODAL: SCHNELL_MODAL,
})
const settingsDe = (extra = {}) => {
  const settings = logoSettings({ ...ENV, ...extra })
  assert.ok(!('missing' in settings), JSON.stringify(settings))
  return settings
}
const PROMPT = buildLogoPrompt(LOGO).prompt
// The real message of L0 with its code in front, the way the binding is assumed to throw it (as in logo-image.test.mjs).
const NSFW = '8007: AiError: AiError: Input prompt contains NSFW content. (64488fe0-571f-486a-bd2b-71df19a4d010)'

// ─── Spies: one call more than the steps given fails the test ───

function aiQue(...steps) {
  const ai = {
    calls: [],
    async run(model, inputs) {
      ai.calls.push({ model, inputs })
      const step = steps[ai.calls.length - 1]
      if (!step) throw new assert.AssertionError({ message: `llamada ${ai.calls.length} a Workers AI no esperada` })
      return step()
    },
  }
  return ai
}
const waiOk = (image = IMAGEN_WAI) => () => ({ image })
const waiError = (message) => () => {
  throw new Error(message)
}

/** fetch by URL: one list of steps for /generar and one for /procesar. */
function modalQue({ generar = [], procesar = [] } = {}) {
  const spy = async (url, init) => {
    const call = { url: String(url), method: init.method, headers: new Headers(init.headers), body: JSON.parse(init.body), signal: init.signal }
    spy.calls.push(call)
    const steps = call.url === GENERAR_URL ? generar : call.url === PROCESAR_URL ? procesar : null
    if (steps === null) throw new assert.AssertionError({ message: `fetch a una URL no esperada: ${call.url}` })
    const done = spy.calls.filter((c) => c.url === call.url).length
    const step = steps[done - 1]
    if (!step) throw new assert.AssertionError({ message: `llamada ${done} a ${call.url} no esperada` })
    return step(init)
  }
  spy.calls = []
  spy.generar = () => spy.calls.filter((c) => c.url === GENERAR_URL)
  spy.procesar = () => spy.calls.filter((c) => c.url === PROCESAR_URL)
  return spy
}
const ok = (body) => () => Response.json(body)
const status = (code, body = { error: 'detalle interno' }) => () => Response.json(body, { status: code })
const red = () => () => {
  throw new TypeError('network down')
}
const hang = () => (init) =>
  new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }))

const run = (ai, fetch, { settings = settingsDe(), logo = LOGO, deadline = Date.now() + 5000 } = {}) =>
  generarLogo(logo, settings, deadline, { ai, fetch })
const elegidas = (result) => result.opciones.map((o) => `${o.grilla}:${o.q}`)
const backends = (result) => result.llamadas.map((l) => `${l.grilla}:${l.backend}:${l.resultado}`)

const dos = [entregable(1, DH[0]), descartada(2, 'rechazo_2a1'), entregable(3, DH[1]), descartada(4, 'toca_corte')]
const tres = [entregable(1, DH[0]), entregable(2, DH[1]), descartada(3, 'repetida'), entregable(4, DH[2])]
const cuatroNuevas = [entregable(1, DH[4]), entregable(2, DH[5]), entregable(3, DH[6]), entregable(4, DH[7])]

// ─── Pure parts ─────────────────────────────────────────────────────────────

test('constants: 2 grids, 4 options, 5 bits, and the worst case of 3 image calls', () => {
  assert.equal(LOGO_MAX_GRILLAS, 2)
  assert.equal(LOGO_MAX_OPCIONES, 4)
  assert.equal(UMBRAL_REPETIDA, 5)
  assert.equal(LOGO_MAX_LLAMADAS_IMAGEN, 3)
})

test('hamming counts the different bits of two 64-bit dHashes', () => {
  assert.equal(hamming('0000000000000000', '0000000000000000'), 0)
  assert.equal(hamming('0000000000000000', 'ffffffffffffffff'), 64)
  assert.equal(hamming('000000000000001f', '0000000000000000'), 5)
  assert.equal(hamming('000000000000003f', '0000000000000000'), 6)
  assert.equal(hamming('8000000000000000', '0000000000000001'), 2)
  assert.equal(hamming('f0f0f0f0f0f0f0f0', '0f0f0f0f0f0f0f0f'), 64)
  assert.equal(hamming('123456789abcdef0', '123456789abcdef1'), 1)
})

test('same model: the two ids of schnell are the same model; an unknown id is never the same, not even itself', () => {
  assert.equal(mismoModelo(SCHNELL_WAI, SCHNELL_MODAL), true)
  assert.equal(mismoModelo(SCHNELL_MODAL, SCHNELL_WAI), true)
  assert.equal(mismoModelo(SCHNELL_WAI, 'black-forest-labs/FLUX.1-dev'), false)
  assert.equal(mismoModelo('@cf/prueba/otro', '@cf/prueba/otro'), false)
  assert.equal(mismoModelo('toString', 'toString'), false)
})

test('settings: every variable that is missing or wrong is named', () => {
  assert.ok(!('missing' in logoSettings(ENV)))
  assert.deepEqual(logoSettings({}).missing, [
    'LOGO_MODELO_SIMPLE',
    'LOGO_MODELO_DETALLADO',
    'LOGO_WAI_TIMEOUT_MS',
    'MODAL_GENERAR_URL',
    'MODAL_KEY',
    'MODAL_SECRET',
    'MODAL_PROCESAR_URL',
    'LOGO_MIN_OPCIONES',
    'LOGO_MIN_SEGUNDA_MS',
    'LOGO_TIMEOUT_BUDGET_MS',
    'LOGO_MODELO_MODAL',
  ])
  const wrong = {
    MODAL_PROCESAR_URL: ['http://cuenta--procesar.modal.run', `${PROCESAR_URL}?k=1`, `${PROCESAR_URL}#x`, 'https://u:p@x.modal.run', ' '],
    LOGO_MIN_OPCIONES: ['0', '5', '2.5', 'tres', ''],
    LOGO_MIN_SEGUNDA_MS: ['0', '-1', '15s', '2.5', '', '2147483648'],
    // Over 2^31 - 1 a timer fires at once (the same ceiling as LOGO_WAI_TIMEOUT_MS).
    LOGO_TIMEOUT_BUDGET_MS: ['0', '-1', '90s', '2147483648', '99999999999999999999'],
    LOGO_MODELO_MODAL: ['', '   '],
  }
  for (const [name, values] of Object.entries(wrong)) {
    for (const value of values) {
      assert.deepEqual(logoSettings({ ...ENV, [name]: value }).missing, [name], `${name}=${value}`)
    }
  }
  assert.equal(settingsDe({ LOGO_MIN_OPCIONES: '4' }).minOpciones, 4)
  assert.equal(settingsDe({ LOGO_MIN_OPCIONES: '1' }).minOpciones, 1)
  assert.equal(settingsDe({ LOGO_TIMEOUT_BUDGET_MS: '2147483647' }).budgetMs, 2147483647, 'the ceiling itself is valid')
  assert.equal(settingsDe({ LOGO_MIN_SEGUNDA_MS: '2147483647' }).minSegundaMs, 2147483647)
  assert.equal(settingsDe({ LOGO_MIN_SEGUNDA_MS: '15000' }).minSegundaMs, 15000)
})

// ─── One grid ───────────────────────────────────────────────────────────────

test('3 deliverable options: no second grid, 1 image call', async () => {
  const ai = aiQue(waiOk())
  const fetch = modalQue({ procesar: [ok(procesado(tres))] })
  const result = await run(ai, fetch)
  assert.equal(result.kind, 'ok')
  assert.equal(result.grillas, 1)
  assert.equal(result.backend, 'workers-ai')
  assert.deepEqual(elegidas(result), ['1:1', '1:2', '1:4'])
  assert.equal(result.llamadasImagen, 1)
  assert.equal(ai.calls.length, 1)
  assert.equal(fetch.generar().length, 0)
  assert.equal(fetch.procesar().length, 1)
})

test('/procesar gets the exact URL, the keys only in headers and exactly {imagen, detail, texture}', async () => {
  const logo = { ...LOGO, detail: 'detailed', texture: 'rough' }
  const fetch = modalQue({ procesar: [ok(procesado(tres, { detail: 'detailed', texture: 'rough' }))] })
  await run(aiQue(waiOk()), fetch, { logo })
  const [call] = fetch.procesar()
  assert.equal(call.url, PROCESAR_URL)
  assert.equal(call.method, 'POST')
  assert.equal(call.headers.get('Content-Type'), 'application/json')
  assert.equal(call.headers.get('Modal-Key'), MODAL_KEY)
  assert.equal(call.headers.get('Modal-Secret'), MODAL_SECRET)
  assert.deepEqual(call.body, { imagen: IMAGEN_WAI, detail: 'detailed', texture: 'rough' })
  assert.deepEqual(Object.keys(call.body), ['imagen', 'detail', 'texture'])
  assert.ok(!call.url.includes(MODAL_KEY) && !call.url.includes(MODAL_SECRET))
  assert.ok(call.signal instanceof AbortSignal)
})

test('the options come out with the fields of LogoOption, in q order', async () => {
  const desordenadas = [entregable(4, DH[2]), entregable(1, DH[0]), entregable(2, DH[1])]
  const result = await run(aiQue(waiOk()), modalQue({ procesar: [ok(procesado(desordenadas))] }))
  assert.deepEqual(elegidas(result), ['1:1', '1:2', '1:4'])
  const [primera] = result.opciones
  assert.deepEqual(Object.keys(primera).sort(), ['caso', 'chica', 'dhash', 'grilla', 'nodos', 'q', 'svg', 'textura'])
  assert.deepEqual(primera.chica, { '16': { svg: '<svg data-sim="chica-16-q1"/>', llega: true }, '32': { svg: '<svg data-sim="chica-32-q1"/>', llega: true } })
  assert.equal(primera.svg, entregable(1, DH[0]).svg)
  assert.equal(primera.dhash, DH[0])
})

// ─── Second grid (D28.4) ────────────────────────────────────────────────────

test('2 deliverable options: second grid at Workers AI, and the first 4 in order (grid 1, then grid 2)', async () => {
  const ai = aiQue(waiOk(), waiOk('/9j/segunda'))
  const fetch = modalQue({ procesar: [ok(procesado(dos)), ok(procesado(cuatroNuevas))] })
  const result = await run(ai, fetch)
  assert.equal(result.kind, 'ok')
  assert.equal(result.grillas, 2)
  assert.deepEqual(elegidas(result), ['1:1', '1:3', '2:1', '2:2'])
  assert.equal(ai.calls.length, 2)
  assert.deepEqual(ai.calls.map((c) => c.inputs), [{ prompt: PROMPT, steps: 4 }, { prompt: PROMPT, steps: 4 }])
  assert.equal(fetch.generar().length, 0)
  assert.deepEqual(fetch.procesar().map((c) => c.body.imagen), [IMAGEN_WAI, '/9j/segunda'])
  assert.equal(result.llamadasImagen, 2)
  assert.deepEqual(backends(result), ['1:workers-ai:ok', '1:procesar:ok', '2:workers-ai:ok', '2:procesar:ok'])
})

test('LOGO_MIN_OPCIONES is a strict minimum: with 2 and a minimum of 2, no second grid', async () => {
  const ai = aiQue(waiOk())
  const result = await run(ai, modalQue({ procesar: [ok(procesado(dos))] }), { settings: settingsDe({ LOGO_MIN_OPCIONES: '2' }) })
  assert.equal(result.grillas, 1)
  assert.equal(ai.calls.length, 1)
  // And with a minimum of 4, 3 options ask for a second grid.
  const ai4 = aiQue(waiOk(), waiOk())
  const four = await run(ai4, modalQue({ procesar: [ok(procesado(tres)), ok(procesado(cuatroNuevas))] }), {
    settings: settingsDe({ LOGO_MIN_OPCIONES: '4' }),
  })
  assert.equal(four.grillas, 2)
  assert.deepEqual(elegidas(four), ['1:1', '1:2', '1:4', '2:1'])
})

test('first grid from Modal: the second goes straight to Modal, without asking Workers AI again', async () => {
  const ai = aiQue(waiError(NSFW))
  const fetch = modalQue({
    generar: [ok(generado()), ok(generado('iVBORw0KGgo-segunda', 77))],
    procesar: [ok(procesado(dos)), ok(procesado(cuatroNuevas))],
  })
  const result = await run(ai, fetch)
  assert.equal(result.kind, 'ok')
  assert.equal(result.backend, 'modal')
  assert.equal(ai.calls.length, 1, 'Workers AI ya falló en este logo: no se le vuelve a pedir')
  assert.equal(fetch.generar().length, 2)
  assert.deepEqual(fetch.generar().map((c) => c.body), [{ prompt: PROMPT }, { prompt: PROMPT }])
  assert.deepEqual(fetch.procesar().map((c) => c.body.imagen), [IMAGEN_MODAL, 'iVBORw0KGgo-segunda'])
  assert.equal(result.llamadasImagen, 3)
  assert.equal(result.llamadasImagen, LOGO_MAX_LLAMADAS_IMAGEN, 'este es uno de los peores casos')
  assert.deepEqual(backends(result), ['1:workers-ai:nsfw', '1:modal:ok', '1:procesar:ok', '2:modal:ok', '2:procesar:ok'])
})

test('first grid from Workers AI, second fails there: Modal, because it runs the same model', async () => {
  const ai = aiQue(waiOk(), waiError('3040: AiError: Capacity temporarily exceeded (0a1b2c3d)'))
  const fetch = modalQue({ generar: [ok(generado())], procesar: [ok(procesado(dos)), ok(procesado(cuatroNuevas))] })
  const result = await run(ai, fetch)
  assert.equal(result.kind, 'ok')
  assert.equal(result.backend, 'workers-ai')
  assert.equal(ai.calls.length, 2)
  assert.equal(fetch.generar().length, 1)
  assert.deepEqual(elegidas(result), ['1:1', '1:3', '2:1', '2:2'])
  assert.equal(result.llamadasImagen, LOGO_MAX_LLAMADAS_IMAGEN)
  assert.deepEqual(backends(result), ['1:workers-ai:ok', '1:procesar:ok', '2:workers-ai:capacidad', '2:modal:ok', '2:procesar:ok'])
})

test('second grid fails at Workers AI and Modal runs another model: no Modal, the first grid is delivered', async () => {
  for (const extra of [{ LOGO_MODELO_MODAL: 'black-forest-labs/FLUX.1-dev' }, { LOGO_MODELO_SIMPLE: '@cf/prueba/otro-modelo' }]) {
    const ai = aiQue(waiOk(), waiError(NSFW))
    const fetch = modalQue({ procesar: [ok(procesado(dos))] })
    const result = await run(ai, fetch, { settings: settingsDe(extra) })
    assert.equal(result.kind, 'ok', JSON.stringify(extra))
    assert.equal(result.grillas, 2)
    assert.deepEqual(elegidas(result), ['1:1', '1:3'])
    assert.equal(fetch.generar().length, 0, JSON.stringify(extra))
    assert.equal(result.llamadasImagen, 2)
  }
})

test('the first grid still goes to Modal when Workers AI fails, whatever LOGO_MODELO_MODAL says (step 8)', async () => {
  const fetch = modalQue({ generar: [ok(generado())], procesar: [ok(procesado(tres))] })
  const result = await run(aiQue(waiError(NSFW)), fetch, { settings: settingsDe({ LOGO_MODELO_MODAL: 'otro/modelo' }) })
  assert.equal(result.kind, 'ok')
  assert.equal(result.backend, 'modal')
})

test('never a third grid, and never more than 3 image calls', async () => {
  const scenarios = {
    'wai, wai': [aiQue(waiOk(), waiOk()), modalQue({ procesar: [ok(procesado(dos)), ok(procesado([entregable(1, DH[4])]))] })],
    'wai falla, modal, modal': [aiQue(waiError(NSFW)), modalQue({ generar: [ok(generado()), ok(generado())], procesar: [ok(procesado(dos)), ok(procesado([descartada(1, 'sin_simbolo')]))] })],
    'wai, wai falla, modal': [aiQue(waiOk(), waiError(NSFW)), modalQue({ generar: [ok(generado())], procesar: [ok(procesado([])), ok(procesado([]))] })],
  }
  for (const [name, [ai, fetch]] of Object.entries(scenarios)) {
    const result = await run(ai, fetch)
    assert.ok(result.llamadasImagen <= LOGO_MAX_LLAMADAS_IMAGEN, name)
    assert.equal(fetch.procesar().length, 2, `${name}: dos grillas, no tres`)
    assert.equal(new Set(result.llamadas.map((l) => l.grilla)).size, 2, name)
  }
})

// ─── Repeated across grids ──────────────────────────────────────────────────

test('a second-grid option at <= 5 bits of a first-grid option is dropped; at 6 bits it stays', async () => {
  const cinco = '000000000000001f' // 5 bits from DH[0]
  const seis = '000000000000003f' // 6 bits from DH[0]
  const segunda = [entregable(1, cinco), entregable(2, seis), entregable(3, DH[4])]
  const result = await run(aiQue(waiOk(), waiOk()), modalQue({ procesar: [ok(procesado(dos)), ok(procesado(segunda))] }))
  assert.deepEqual(elegidas(result), ['1:1', '1:3', '2:2', '2:3'])
  assert.deepEqual(result.opciones.map((o) => o.dhash), [DH[0], DH[1], seis, DH[4]])
})

test('also against the second option of the first grid, not only the first one', async () => {
  const cercaDeLaSegunda = 'fffffffffffffff0' // 4 bits from DH[1]
  const result = await run(aiQue(waiOk(), waiOk()), modalQue({ procesar: [ok(procesado(dos)), ok(procesado([entregable(1, cercaDeLaSegunda)]))] }))
  assert.deepEqual(elegidas(result), ['1:1', '1:3'])
})

test('a dropped option of the first grid is not a reference', async () => {
  const conDescartada = [entregable(1, DH[0]), descartada(2, 'rechazo_2a1', DH[3])]
  const result = await run(aiQue(waiOk(), waiOk()), modalQue({ procesar: [ok(procesado(conDescartada)), ok(procesado([entregable(1, DH[3])]))] }))
  assert.deepEqual(elegidas(result), ['1:1', '2:1'])
})

// ─── Failures ───────────────────────────────────────────────────────────────

test('first grid: no image is no_disponible, a malformed request of ours is error_pedido', async () => {
  const sinImagen = await run(aiQue(waiError(NSFW)), modalQue({ generar: [status(500)] }))
  assert.equal(sinImagen.kind, 'no_disponible')
  assert.equal(sinImagen.llamadasImagen, 2)

  const fetch = modalQue()
  const pedido = await run(aiQue(waiError("5006: AiError: Bad input (c7896e83-5a28)")), fetch)
  assert.equal(pedido.kind, 'error_pedido')
  assert.equal(pedido.llamadasImagen, 1)
  assert.equal(fetch.calls.length, 0, 'ni Modal ni /procesar')
})

test('first grid: /procesar failing ends the logo; a 400 is ours (error_pedido) and keeps its code', async () => {
  const sinChica = { ...entregable(1, DH[0]), chica: { '16': { svg: '<svg/>', llega: true } } }
  const { descarte: _quitado, ...sinDescarte } = entregable(1, DH[0])
  const cases = {
    '500': [status(500), 'no_disponible', 'http'],
    '400': [status(400, { error: 'tamano', detalle: 'la grilla mide 512x512' }), 'error_pedido', 'error_pedido'],
    'red': [red(), 'no_disponible', 'red'],
    'timeout': [hang(), 'no_disponible', 'timeout'],
    'sin opciones': [ok({ mal_formada: false }), 'no_disponible', 'respuesta'],
    'dhash roto': [ok(procesado([entregable(1, 'XYZ')])), 'no_disponible', 'respuesta'],
    'caso raro': [ok(procesado([entregable(1, DH[0], { caso: 'oval' })])), 'no_disponible', 'respuesta'],
    'sin svg': [ok(procesado([entregable(1, DH[0], { svg: null })])), 'no_disponible', 'respuesta'],
    'sin chica de 32': [ok(procesado([sinChica])), 'no_disponible', 'respuesta'],
    'q fuera de 1..4': [ok(procesado([entregable(5, DH[0])])), 'no_disponible', 'respuesta'],
    // `descarte` is null (deliverable) or a non-empty text (dropped): anything else is not what /procesar promises, even if
    // the rest of the option is a perfect deliverable one.
    'descarte ausente': [ok(procesado([sinDescarte])), 'no_disponible', 'respuesta'],
    'descarte false': [ok(procesado([entregable(1, DH[0], { descarte: false })])), 'no_disponible', 'respuesta'],
    'descarte 0': [ok(procesado([entregable(1, DH[0], { descarte: 0 })])), 'no_disponible', 'respuesta'],
    'descarte objeto': [ok(procesado([entregable(1, DH[0], { descarte: {} })])), 'no_disponible', 'respuesta'],
    'descarte texto vacio': [ok(procesado([entregable(1, DH[0], { descarte: '' })])), 'no_disponible', 'respuesta'],
    'opciones sin campos': [ok({ opciones: [{}, {}, {}, {}] }), 'no_disponible', 'respuesta'],
    'descarte renombrado': [ok({ opciones: [{ q: 1, motivo_descarte: 'sin_simbolo' }] }), 'no_disponible', 'respuesta'],
    'una buena y una rota': [ok(procesado([entregable(1, DH[0]), entregable(2, DH[1], { descarte: false })])), 'no_disponible', 'respuesta'],
  }
  for (const [name, [step, kind, resultado]] of Object.entries(cases)) {
    const ai = aiQue(waiOk())
    const result = await run(ai, modalQue({ procesar: [step] }), { deadline: Date.now() + 300 })
    assert.equal(result.kind, kind, name)
    assert.equal(ai.calls.length, 1, `${name}: sin segunda grilla`)
    const llamada = result.llamadas.find((l) => l.backend === 'procesar')
    assert.equal(llamada.resultado, resultado, name)
    if (name === '400') assert.equal(llamada.codigo, 'tamano')
  }
})

test('/procesar 400: only a stable code goes to the log; a code with text of the request says otro', async () => {
  for (const [error, esperado] of [
    ['tamano', 'tamano'],
    ['campo_extra:imagen', 'campo_extra:imagen'],
    [`Campo_Extra: ${LOGO.subject}`, 'otro'],
    ['a'.repeat(65), 'otro'],
  ]) {
    const result = await run(aiQue(waiOk()), modalQue({ procesar: [status(400, { error, detalle: 'x' })] }), { deadline: Date.now() + 300 })
    assert.equal(result.kind, 'error_pedido', error)
    const llamada = result.llamadas.find((l) => l.backend === 'procesar')
    assert.equal(llamada.codigo, esperado, error)
    assert.ok(!JSON.stringify(result.llamadas).includes(LOGO.subject), 'el concepto en el log')
  }
})

test('/procesar answers that are not a 200 or a 400 are not read: the body is cancelled and nothing waits for it', async () => {
  let cancelado = false
  const cuerpo = new ReadableStream({
    start() {},
    cancel() {
      cancelado = true
    },
  })
  const started = Date.now()
  const result = await run(aiQue(waiOk()), modalQue({ procesar: [() => new Response(cuerpo, { status: 503 })] }), { deadline: Date.now() + 5000 })
  assert.ok(Date.now() - started < 1000, `tardó ${Date.now() - started} ms`)
  assert.equal(result.kind, 'no_disponible')
  assert.equal(result.llamadas.find((l) => l.backend === 'procesar').resultado, 'http')
  assert.equal(cancelado, true)
})

test('second grid failing (image or /procesar) delivers the first grid', async () => {
  const imagen = await run(aiQue(waiError(NSFW)), modalQue({ generar: [ok(generado()), status(503)], procesar: [ok(procesado(dos))] }))
  assert.equal(imagen.kind, 'ok')
  assert.deepEqual(elegidas(imagen), ['1:1', '1:3'])
  assert.equal(imagen.grillas, 2)

  const proc = await run(aiQue(waiOk(), waiOk()), modalQue({ procesar: [ok(procesado(dos)), status(500)] }))
  assert.equal(proc.kind, 'ok')
  assert.deepEqual(elegidas(proc), ['1:1', '1:3'])
})

test('every option of both grids dropped: sin_opciones, with its image calls', async () => {
  const nada = [descartada(1, 'sin_simbolo'), descartada(2, 'rechazo_2a1'), descartada(3, 'toca_corte'), descartada(4, 'sobre_tope_nodos')]
  const result = await run(aiQue(waiOk(), waiOk()), modalQue({ procesar: [ok(procesado(nada)), ok(procesado(nada))] }))
  assert.equal(result.kind, 'sin_opciones')
  assert.equal(result.grillas, 2)
  assert.equal(result.llamadasImagen, 2)
})

test('a malformed request of ours in the second grid is error_pedido when no option is left, not sin_opciones', async () => {
  const nada = [descartada(1, 'sin_simbolo'), descartada(2, 'rechazo_2a1'), descartada(3, 'toca_corte'), descartada(4, 'sobre_tope_nodos')]
  const pedido5006 = waiError('5006: AiError: Bad input (c7896e83-5a28)')
  const scenarios = {
    'wai_pedido en la segunda imagen': [aiQue(waiOk(), pedido5006), modalQue({ procesar: [ok(procesado(nada))] }), 2],
    '400 de /generar de Modal en la segunda imagen': [
      aiQue(waiError(NSFW)),
      modalQue({ generar: [ok(generado()), status(400, { error: 'campo_extra:prompt', detalle: 'x' })], procesar: [ok(procesado(nada))] }),
      3,
    ],
    '400 de /procesar en la segunda grilla': [
      aiQue(waiOk(), waiOk()),
      modalQue({ procesar: [ok(procesado(nada)), status(400, { error: 'tamano', detalle: 'la grilla mide 512x512' })] }),
      2,
    ],
  }
  for (const [name, [ai, fetch, imagenes]] of Object.entries(scenarios)) {
    const result = await run(ai, fetch)
    assert.equal(result.kind, 'error_pedido', name)
    assert.equal(result.llamadasImagen, imagenes, `${name}: las llamadas de imagen se cuentan igual`)
    assert.equal(new Set(result.llamadas.map((l) => l.grilla)).size, 2, `${name}: hubo segunda grilla`)
  }
})

test('a malformed request of ours in the second grid does not hide the first grid: its options are delivered', async () => {
  const imagen = await run(aiQue(waiOk(), waiError('5006: AiError: Bad input (c7896e83-5a28)')), modalQue({ procesar: [ok(procesado(dos))] }))
  assert.equal(imagen.kind, 'ok')
  assert.equal(imagen.grillas, 2)
  assert.deepEqual(elegidas(imagen), ['1:1', '1:3'])

  const proc = await run(aiQue(waiOk(), waiOk()), modalQue({ procesar: [ok(procesado(dos)), status(400, { error: 'tamano', detalle: 'x' })] }))
  assert.equal(proc.kind, 'ok')
  assert.deepEqual(elegidas(proc), ['1:1', '1:3'])
})

test('a second grid that fails for any other reason still ends as sin_opciones when no option is left', async () => {
  const nada = [descartada(1, 'sin_simbolo'), descartada(2, 'rechazo_2a1'), descartada(3, 'toca_corte'), descartada(4, 'sobre_tope_nodos')]
  const result = await run(aiQue(waiOk(), waiError(NSFW)), modalQue({ generar: [status(503)], procesar: [ok(procesado(nada))] }))
  assert.equal(result.kind, 'sin_opciones')
  assert.equal(result.grillas, 2)
})

test('the second grid needs LOGO_MIN_SEGUNDA_MS left: below it the first grid is delivered, at it there is a second grid', async () => {
  const realNow = Date.now
  const settings = settingsDe({ LOGO_MIN_SEGUNDA_MS: '1000' })
  try {
    for (const [left, grillas] of [[1, 1], [999, 1], [1000, 2], [1001, 2]]) {
      const deadline = realNow() + 5000
      const ai = aiQue(waiOk(), waiOk())
      const fetch = modalQue({
        procesar: [
          () => {
            // The clock jumps once the first /procesar answers, so exactly `left` ms are left for a second grid.
            Date.now = () => deadline - left
            return Response.json(procesado(dos))
          },
          ok(procesado(cuatroNuevas)),
        ],
      })
      const result = await run(ai, fetch, { deadline, settings })
      Date.now = realNow
      assert.equal(result.kind, 'ok', `quedan ${left} ms`)
      assert.equal(result.grillas, grillas, `quedan ${left} ms`)
      assert.equal(ai.calls.length, grillas, `quedan ${left} ms: una llamada de imagen por grilla`)
      assert.equal(result.llamadasImagen, grillas, `quedan ${left} ms`)
      assert.equal(fetch.procesar().length, grillas, `quedan ${left} ms`)
      assert.deepEqual(elegidas(result), grillas === 1 ? ['1:1', '1:3'] : ['1:1', '1:3', '2:1', '2:2'], `quedan ${left} ms`)
    }
  } finally {
    Date.now = realNow
  }
})

test('no time left after the first grid: no second grid', async () => {
  const realNow = Date.now
  const deadline = realNow() + 5000
  try {
    const ai = aiQue(waiOk())
    const fetch = modalQue({
      procesar: [
        () => {
          const later = deadline + 1
          Date.now = () => later
          return Response.json(procesado(dos))
        },
      ],
    })
    const result = await run(ai, fetch, { deadline })
    assert.equal(result.kind, 'ok')
    assert.equal(result.grillas, 1)
    assert.equal(ai.calls.length, 1)
  } finally {
    Date.now = realNow
  }
})

test('the calls for the log carry no prompt, subject, image, URL, key or SVG', async () => {
  const fetch = modalQue({ generar: [ok(generado()), ok(generado())], procesar: [ok(procesado(dos)), ok(procesado(cuatroNuevas))] })
  const result = await run(aiQue(waiError(NSFW)), fetch)
  const text = JSON.stringify(result.llamadas)
  for (const secret of [PROMPT, LOGO.subject, LOGO.brand_name, IMAGEN_MODAL, GENERAR_URL, PROCESAR_URL, MODAL_KEY, MODAL_SECRET, '<svg']) {
    assert.ok(!text.includes(secret), `el log de llamadas incluye ${secret}`)
  }
  assert.deepEqual(Object.keys(result.llamadas.find((l) => l.backend === 'procesar')).sort(), ['backend', 'codigo', 'entregables', 'grilla', 'ms', 'resultado', 'status'])
})
