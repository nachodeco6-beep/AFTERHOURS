// Tests for the logo image (W6, step 8): Workers AI first, Modal when it fails. Run with «npm test».
// Every answer here is SIMULATED: the `ai` binding and `fetch` are spies written by hand, and the images are not the
// output of a model. The real calls are step 12b. The error messages of 8007 and 5006 are the real ones of L0
// (resultados_errores/l0/generar/), with their code in front, the way the binding is assumed to throw them.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  WAI_STEPS,
  clasificarErrorWai,
  codigoErrorWai,
  codigoModal400,
  generarImagenLogo,
  logoImageSettings,
} from '../src/logo-image.ts'
import { buildLogoPrompt } from '../src/logo-prompt.ts'
import { LOGO } from './support/logo.mjs'

const ENV = Object.freeze({
  LOGO_MODELO_SIMPLE: '@cf/prueba/modelo-simple',
  LOGO_MODELO_DETALLADO: '@cf/prueba/modelo-detallado',
  LOGO_WAI_TIMEOUT_MS: '200',
  MODAL_GENERAR_URL: 'https://cuenta--afterhours-logo-fluxschnell-generar.modal.run',
  MODAL_KEY: 'wk-clave-no-real',
  MODAL_SECRET: 'ws-secreto-no-real',
})
const SETTINGS = logoImageSettings(ENV)
const PROMPT = buildLogoPrompt(LOGO).prompt
const IMAGEN_WAI = '/9j/4AAQ-simulada'
const IMAGEN_MODAL = 'iVBORw0KGgo-simulada'
const NSFW_L0 = 'AiError: AiError: Input prompt contains NSFW content. (64488fe0-571f-486a-bd2b-71df19a4d010)'
const BAD_INPUT_L0 =
  "AiError: Bad input: Error: Additional or unevaluated properties '/seed' at '/' not allowed (c7896e83-5a28-4a6a-95e0-e1dd923f8a0f)"

// ─── Spies: they count calls; one call too many fails the test ───

function aiQue(step) {
  const ai = {
    calls: [],
    // Not `async`: the promise of the step goes out as it is, with no extra ticks, so a rejection caused by an abort
    // reaches the race in the same order as it happens (a test depends on who wins the race: the timeout or the abort).
    run(model, inputs, options) {
      ai.calls.push({ model, inputs, options })
      try {
        if (ai.calls.length > 1) throw new assert.AssertionError({ message: 'segunda llamada a Workers AI' })
        return Promise.resolve(step(options))
      } catch (err) {
        return Promise.reject(err)
      }
    },
  }
  return ai
}

function modalQue(...steps) {
  const spy = async (url, init) => {
    spy.calls.push({ url: String(url), method: init.method, headers: new Headers(init.headers), body: init.body, signal: init.signal })
    const step = steps[spy.calls.length - 1]
    if (!step) throw new assert.AssertionError({ message: `llamada ${spy.calls.length} a Modal no esperada` })
    return step(init)
  }
  spy.calls = []
  return spy
}

const waiOk = (image = IMAGEN_WAI) => () => ({ image })
const waiError = (message, extra = {}) => () => {
  throw Object.assign(new Error(message), extra)
}
const waiCodigo = (codigo, texto = 'AiError: algo') => waiError(`${codigo}: ${texto}`)
const waiCuelga = () => () => new Promise(() => {})
// Hangs until the signal it was given is aborted, and then fails with 3008 (the way a real abort would).
const waiCuelgaConSenal = () => (options) =>
  new Promise((_, reject) => {
    options.signal.addEventListener('abort', () => reject(new Error('3008: AiError: Request was aborted')), { once: true })
  })

const modalOk = (extra = {}) => () =>
  Response.json({ imagen: IMAGEN_MODAL, formato: 'png', seed: 230451203, clip_tokens: 76, t5_tokens: 84, ...extra })
const modalStatus = (status, body = { error: 'interno', detalle: 'x' }) => () => Response.json(body, { status })
// Only ends if the code gave fetch its signal.
const modalCuelga = () => (init) =>
  new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }))
// Headers arrive, the body never does, and nothing ties it to the signal.
const modalCuelgaCuerpo = () => () => new Response(new ReadableStream({ start() {} }), { status: 200 })

const enUnMinuto = () => Date.now() + 60_000

async function correr(ai, fetch, { logo = LOGO, settings = SETTINGS, deadline = enUnMinuto() } = {}) {
  return generarImagenLogo(logo, settings, deadline, { ai, fetch })
}

/** Nothing of the user, of the URL or of the keys in what goes to the log. */
function sinDatos(result) {
  const texto = JSON.stringify(result.llamadas)
  for (const prohibido of [PROMPT, LOGO.subject, LOGO.style, ENV.MODAL_GENERAR_URL, ENV.MODAL_KEY, ENV.MODAL_SECRET, 'modal.run']) {
    assert.ok(!texto.includes(prohibido), `las llamadas tienen ${prohibido}: ${texto}`)
  }
}

// ─── Workers AI answers ───

test('a Workers AI success does not call Modal and gives the image as it came', async () => {
  const ai = aiQue(waiOk())
  const fetch = modalQue()
  const result = await correr(ai, fetch)
  assert.equal(fetch.calls.length, 0)
  assert.equal(ai.calls.length, 1)
  assert.equal(result.kind, 'ok')
  assert.equal(result.backend, 'workers-ai')
  assert.equal(result.imagen, IMAGEN_WAI)
  assert.equal(result.modelo, ENV.LOGO_MODELO_SIMPLE)
  assert.deepEqual(result.llamadas.map((c) => [c.backend, c.resultado]), [['workers-ai', 'ok']])
  sinDatos(result)
})

test('Workers AI gets the prompt built by the code and 4 steps, nothing else (no seed: 5006 in L0)', async () => {
  const ai = aiQue(waiOk())
  await correr(ai, modalQue())
  assert.equal(WAI_STEPS, 4)
  assert.deepEqual(ai.calls[0].inputs, { prompt: PROMPT, steps: 4 })
})

test('the model comes from the variable of the detail (D9)', async () => {
  for (const [detail, modelo] of [['simple', ENV.LOGO_MODELO_SIMPLE], ['detailed', ENV.LOGO_MODELO_DETALLADO]]) {
    const ai = aiQue(waiOk())
    const result = await correr(ai, modalQue(), { logo: { ...LOGO, detail } })
    assert.equal(ai.calls[0].model, modelo, detail)
    assert.equal(result.modelo, modelo, detail)
    assert.equal(result.llamadas[0].modelo, modelo, detail)
  }
})

// Every error that goes to Modal, with the reason it leaves in the log (Santino, 27/11: everything but a malformed request).
const A_MODAL = [
  ['8007 with the real L0 message', waiCodigo(8007, NSFW_L0), 'nsfw', 8007],
  ['8007 in err.code', waiError(NSFW_L0, { code: 8007 }), 'nsfw', 8007],
  ['3036 daily allocation used up', waiCodigo(3036), 'cupo', 3036],
  ['4006 daily allocation (forum)', waiCodigo(4006), 'cupo', 4006],
  ['3040 out of capacity', waiCodigo(3040), 'capacidad', 3040],
  ['3007 timeout', waiCodigo(3007), 'timeout', 3007],
  ['3008 aborted', waiCodigo(3008), 'timeout', 3008],
  ['3023 account blocked (403)', waiCodigo(3023), 'wai_config', 3023],
  ['5035 needs Workers Paid (403)', waiCodigo(5035), 'wai_config', 5035],
  ['5016 model terms (403)', waiCodigo(5016), 'wai_config', 5016],
  ['5018 model not allowed (403)', waiCodigo(5018), 'wai_config', 5018],
  ['3041 model not allowed (403)', waiCodigo(3041), 'wai_config', 3041],
  ['5028 model deprecated (410)', waiCodigo(5028), 'wai_config', 5028],
  ['an error without a code', waiError('InferenceUpstreamError: something broke'), 'servidor', null],
  ['a code not in the table', waiCodigo(3001), 'servidor', 3001],
  ['5005 (405) is not a malformed request', waiCodigo(5005), 'servidor', 5005],
  ['a network error', waiError('network connection lost'), 'servidor', null],
  ['a 200 without image', () => ({}), 'sin_imagen', null],
  ['a 200 with an empty image', waiOk(''), 'sin_imagen', null],
  ['a null answer', () => null, 'sin_imagen', null],
  ['a 200 with an image of only spaces', waiOk('   '), 'sin_imagen', null],
  ['a 200 with an image of only a newline, a tab and a space', waiOk('\n\t '), 'sin_imagen', null],
  [
    'an error that is a plain object with a message (not an Error)',
    () => {
      throw { message: '3036: AiError: daily allocation' }
    },
    'cupo',
    3036,
  ],
  ['an err.code that is not a Workers AI code (400): the code is in the message', waiError('3040: capacity', { code: 400 }), 'capacidad', 3040],
]

for (const [nombre, step, motivo, codigo] of A_MODAL) {
  test(`Workers AI ${nombre}: exactly 1 call to Modal, 0 retries, reason ${motivo}`, async () => {
    const ai = aiQue(step)
    const fetch = modalQue(modalOk())
    const result = await correr(ai, fetch)
    assert.equal(ai.calls.length, 1)
    assert.equal(fetch.calls.length, 1)
    assert.equal(result.kind, 'ok')
    assert.equal(result.backend, 'modal')
    assert.equal(result.motivo, motivo)
    assert.equal(result.imagen, IMAGEN_MODAL)
    assert.deepEqual(result.llamadas.map((c) => [c.backend, c.resultado]), [['workers-ai', motivo], ['modal', 'ok']])
    assert.equal(result.llamadas[0].codigo, codigo)
    sinDatos(result)
  })
}

test('a Workers AI timeout goes to Modal once, without waiting for the inference', async () => {
  const ai = aiQue(waiCuelga())
  const fetch = modalQue(modalOk())
  const started = Date.now()
  const result = await correr(ai, fetch)
  assert.ok(Date.now() - started < 2000, `tardó ${Date.now() - started} ms con un timeout de 200`)
  assert.equal(ai.calls.length, 1)
  assert.equal(fetch.calls.length, 1)
  assert.equal(result.motivo, 'timeout')
  assert.deepEqual(result.llamadas.map((c) => [c.backend, c.resultado]), [['workers-ai', 'timeout'], ['modal', 'ok']])
})

test('the Workers AI timeout never goes past the deadline', async () => {
  const settings = { ...SETTINGS, waiTimeoutMs: 60_000 }
  const fetch = modalQue(modalCuelga())
  const started = Date.now()
  const result = await correr(aiQue(waiCuelga()), fetch, { settings, deadline: Date.now() + 150 })
  assert.ok(Date.now() - started < 2000, `tardó ${Date.now() - started} ms con 150 de presupuesto`)
  assert.equal(result.kind, 'no_disponible')
  assert.equal(result.motivo, 'timeout')
  assert.ok(fetch.calls.length <= 1)
})

test('Workers AI gets a signal that is not aborted at the call and stays so after a success', async () => {
  const ai = aiQue(waiOk())
  await correr(ai, modalQue())
  const { signal } = ai.calls[0].options
  assert.ok(signal instanceof AbortSignal)
  assert.equal(signal.aborted, false)
})

test('the signal is aborted when LOGO_WAI_TIMEOUT_MS passes (200 ms here), not before, and the timeout is the reason', async () => {
  const ai = aiQue(waiCuelgaConSenal())
  const fetch = modalQue(modalOk())
  const promesa = correr(ai, fetch)
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.equal(ai.calls[0].options.signal.aborted, false, 'abortada antes del timeout')
  const result = await promesa
  assert.equal(ai.calls[0].options.signal.aborted, true)
  // The rejection caused by the abort (3008) must not win over the timeout of ours: it leaves no code in the log.
  assert.deepEqual(
    [result.llamadas[0].backend, result.llamadas[0].resultado, result.llamadas[0].codigo],
    ['workers-ai', 'timeout', null],
  )
  assert.equal(result.motivo, 'timeout')
})

test('the signal is also aborted when the deadline comes before LOGO_WAI_TIMEOUT_MS', async () => {
  const ai = aiQue(waiCuelgaConSenal())
  const fetch = modalQue()
  const settings = { ...SETTINGS, waiTimeoutMs: 60_000 }
  const result = await correr(ai, fetch, { settings, deadline: Date.now() + 150 })
  assert.equal(ai.calls[0].options.signal.aborted, true)
  assert.equal(result.kind, 'no_disponible')
  assert.equal(fetch.calls.length, 0)
})

test('a Workers AI error that is not a timeout does not abort the signal', async () => {
  const ai = aiQue(waiCodigo(3036))
  await correr(ai, modalQue(modalOk()))
  assert.equal(ai.calls[0].options.signal.aborted, false)
})

const PEDIDO = [
  [
    '5006 in a plain object with a message (not an Error)',
    () => {
      throw { message: '5006: AiError: Bad input' }
    },
    5006,
  ],
  ['5006 with the real L0 message', waiCodigo(5006, BAD_INPUT_L0), 5006],
  ['5006 in err.code', waiError(BAD_INPUT_L0, { code: 5006 }), 5006],
  ['5004 invalid data', waiCodigo(5004), 5004],
  ['5007 no such model', waiCodigo(5007), 5007],
  ['3003 incomplete request', waiCodigo(3003), 3003],
  ['3006 request too large', waiCodigo(3006), 3006],
  ['3042 invalid model id', waiCodigo(3042), 3042],
]

for (const [nombre, step, codigo] of PEDIDO) {
  test(`Workers AI ${nombre}: our error, no call to Modal`, async () => {
    const ai = aiQue(step)
    const fetch = modalQue()
    const result = await correr(ai, fetch)
    assert.equal(ai.calls.length, 1)
    assert.equal(fetch.calls.length, 0)
    assert.equal(result.kind, 'error_pedido')
    assert.equal(result.backend, 'workers-ai')
    assert.equal(result.codigo, codigo)
    assert.deepEqual(result.llamadas.map((c) => [c.backend, c.resultado, c.codigo]), [['workers-ai', 'wai_pedido', codigo]])
  })
}

// ─── Reading the code of the error ───

test('the code is read from err.code, or from the first NNNN: before the (uuid)', () => {
  assert.equal(codigoErrorWai(Object.assign(new Error('sin codigo en el texto'), { code: 3036 })), 3036)
  assert.equal(codigoErrorWai(new Error(`8007: ${NSFW_L0}`)), 8007)
  assert.equal(codigoErrorWai(new Error('AiError: 4006: you have used up your daily free allocation')), 4006)
  assert.equal(codigoErrorWai(`3040: Capacity temporarily exceeded`), 3040)
  // The real L0 messages, without the code in front: there is no code to read.
  assert.equal(codigoErrorWai(new Error(NSFW_L0)), null)
  assert.equal(codigoErrorWai(new Error('AiError: unexpected (5006: 1111-2222)')), null)
  assert.equal(codigoErrorWai(new Error('15006: five digits are not a code')), null)
  assert.equal(codigoErrorWai(new Error('ref 8007 without a colon')), null)
  assert.equal(codigoErrorWai(Object.assign(new Error('x'), { code: '8007' })), null)
  assert.equal(codigoErrorWai(null), null)
})

test('err.code only counts as an integer from 1000 to 9999; otherwise the message is read', () => {
  const conCodigo = (message, code) => Object.assign(new Error(message), { code })
  assert.equal(codigoErrorWai(conCodigo('5006: AiError: Bad input', 400)), 5006)
  assert.equal(codigoErrorWai(conCodigo('3036: daily', 999)), 3036)
  assert.equal(codigoErrorWai(conCodigo('4006: daily', 10000)), 4006)
  for (const code of [400, 999, 10000, 0, -1]) assert.equal(codigoErrorWai(conCodigo('sin codigo', code)), null, String(code))
  assert.equal(codigoErrorWai(conCodigo('sin codigo', 1000)), 1000)
  assert.equal(codigoErrorWai(conCodigo('sin codigo', 9999)), 9999)
})

test('the message is read from any object with a text message, not only from an Error', () => {
  assert.equal(codigoErrorWai({ message: '5006: AiError: Bad input' }), 5006)
  assert.equal(codigoErrorWai({ message: '3036: x', code: 'abc' }), 3036)
  assert.equal(codigoErrorWai({ message: 5006 }), null)
  assert.equal(codigoErrorWai({ message: null }), null)
  assert.equal(codigoErrorWai({}), null)
  assert.equal(codigoErrorWai(undefined), null)
})

test('digits inside the (uuid) never send a request to Modal as a malformed one, or keep it from going', async () => {
  const fetch = modalQue(modalOk())
  const result = await correr(aiQue(waiError('AiError: unexpected (5006: 1111-2222)')), fetch)
  assert.equal(fetch.calls.length, 1)
  assert.equal(result.motivo, 'servidor')
})

test('the classification table, code by code', () => {
  const esperado = {
    8007: 'nsfw', 3036: 'cupo', 4006: 'cupo', 3040: 'capacidad', 3007: 'timeout', 3008: 'timeout',
    3023: 'wai_config', 5035: 'wai_config', 5016: 'wai_config', 5018: 'wai_config', 3041: 'wai_config', 5028: 'wai_config',
    3039: 'servidor', 5019: 'servidor', 9999: 'servidor',
  }
  for (const [codigo, motivo] of Object.entries(esperado)) {
    assert.deepEqual(clasificarErrorWai({ code: Number(codigo) }), { codigo: Number(codigo), motivo, aModal: true }, codigo)
  }
  for (const codigo of [5004, 5006, 5007, 3003, 3006, 3042]) {
    assert.deepEqual(clasificarErrorWai({ code: codigo }), { codigo, motivo: 'wai_pedido', aModal: false }, String(codigo))
  }
  assert.deepEqual(clasificarErrorWai(new Error('sin codigo')), { codigo: null, motivo: 'servidor', aModal: true })
})

// ─── Modal ───

test('Modal: the same URL as configured, the keys only in the headers, and a body with only the prompt', async () => {
  const fetch = modalQue(modalOk())
  await correr(aiQue(waiCodigo(8007, NSFW_L0)), fetch)
  const [call] = fetch.calls
  assert.equal(call.url, ENV.MODAL_GENERAR_URL)
  assert.equal(call.method, 'POST')
  assert.equal(call.headers.get('Modal-Key'), ENV.MODAL_KEY)
  assert.equal(call.headers.get('Modal-Secret'), ENV.MODAL_SECRET)
  assert.equal(call.headers.get('Content-Type'), 'application/json')
  for (const secreto of [ENV.MODAL_KEY, ENV.MODAL_SECRET]) {
    assert.ok(!call.url.includes(secreto), 'clave en la URL')
    assert.ok(!call.body.includes(secreto), 'clave en el cuerpo')
  }
  // Exactly the fields of modal-logo/afterhours_logo/pedidos.py (CAMPOS_GENERAR): anything else is a 400 there.
  assert.deepEqual(JSON.parse(call.body), { prompt: PROMPT })
  assert.ok(call.signal instanceof AbortSignal)
})

test('Modal: the answer brings the seed and the tokens of CLIP and T5', async () => {
  const result = await correr(aiQue(waiCodigo(3036)), modalQue(modalOk()))
  assert.deepEqual([result.seed, result.clip_tokens, result.t5_tokens], [230451203, 76, 84])
})

test('Modal 400: our error with its code, the detail out of the log, and no retry', async () => {
  const fetch = modalQue(modalStatus(400, { error: 'prompt_largo', detalle: `el prompt "${PROMPT}" mide 2049` }))
  const result = await correr(aiQue(waiCodigo(8007, NSFW_L0)), fetch)
  assert.equal(fetch.calls.length, 1)
  assert.equal(result.kind, 'error_pedido')
  assert.equal(result.backend, 'modal')
  assert.equal(result.codigo, 'prompt_largo')
  assert.deepEqual(result.llamadas[1], { backend: 'modal', resultado: 'error_pedido', status: 400, codigo: 'prompt_largo', ms: result.llamadas[1].ms })
  sinDatos(result)
})

test('an image with spaces around it is not trimmed: it goes on as it came', async () => {
  const result = await correr(aiQue(waiOk(' abc ')), modalQue())
  assert.equal(result.kind, 'ok')
  assert.equal(result.imagen, ' abc ')
})

// The code of a 400 only goes to the log if it is a stable code of pedidos.py (lowercase, _ and :), at most 64 characters.
test('codigoModal400: stable codes pass; anything else is otro; not a text is null', () => {
  for (const codigo of ['prompt_largo', 'campo_extra:prompt', 'tamano', 'a1', 'a'.repeat(64)]) {
    assert.equal(codigoModal400({ error: codigo }), codigo, codigo)
  }
  for (const codigo of ['a'.repeat(65), '', 'Prompt_largo', 'con espacio', 'tamano\n', `campo_extra:${PROMPT}`, 'campo-extra', 'año']) {
    assert.equal(codigoModal400({ error: codigo }), 'otro', JSON.stringify(codigo))
  }
  for (const data of [{ error: 5 }, { error: null }, {}, null]) assert.equal(codigoModal400(data), null)
})

test('Modal 400 with a code that carries the request: the log says otro, never the text', async () => {
  const fetch = modalQue(modalStatus(400, { error: `campo_extra:${PROMPT}`, detalle: 'x' }))
  const result = await correr(aiQue(waiCodigo(8007, NSFW_L0)), fetch)
  assert.equal(result.kind, 'error_pedido')
  assert.equal(result.codigo, 'otro')
  assert.equal(result.llamadas[1].codigo, 'otro')
  sinDatos(result)
})

test('Modal answers that are not a 200 or a 400 are not read: the body is cancelled and nothing waits for it', async () => {
  for (const status of [500, 503, 401, 404]) {
    let cancelado = false
    const cuerpo = new ReadableStream({
      start() {},
      cancel() {
        cancelado = true
      },
    })
    const fetch = modalQue(() => new Response(cuerpo, { status }))
    const started = Date.now()
    const result = await correr(aiQue(waiCodigo(3040)), fetch, { deadline: Date.now() + 5000 })
    assert.ok(Date.now() - started < 1000, `${status}: tardó ${Date.now() - started} ms`)
    assert.equal(result.kind, 'no_disponible')
    assert.equal(result.llamadas[1].resultado, 'http')
    assert.equal(result.llamadas[1].status, status)
    assert.equal(cancelado, true, `${status}: cuerpo sin cancelar`)
  }
})

const MODAL_FALLA = [
  ['a 500', modalStatus(500), 'http', 500],
  ['a 401 (proxy auth)', modalStatus(401), 'http', 401],
  ['a 200 that is not JSON', () => new Response('no es json', { status: 200 }), 'respuesta', 200],
  ['a 200 without imagen', modalOk({ imagen: undefined }), 'respuesta', 200],
  ['a 200 with an empty imagen', modalOk({ imagen: '' }), 'respuesta', 200],
  ['a 200 with an imagen of only spaces', modalOk({ imagen: '   ' }), 'respuesta', 200],
  ['a 200 with an imagen of only a newline and a space', modalOk({ imagen: '\n ' }), 'respuesta', 200],
  ['a 200 without seed', modalOk({ seed: undefined }), 'respuesta', 200],
  ['a 200 with a seed that is not an integer', modalOk({ seed: 1.5 }), 'respuesta', 200],
  ['a 200 without clip_tokens', modalOk({ clip_tokens: '76' }), 'respuesta', 200],
  ['a 200 without t5_tokens', modalOk({ t5_tokens: null }), 'respuesta', 200],
  ['a network error', () => { throw new TypeError('network down') }, 'red', null],
]

for (const [nombre, step, resultado, status] of MODAL_FALLA) {
  test(`Modal ${nombre}: not available, 1 call and no retry`, async () => {
    const ai = aiQue(waiCodigo(3040))
    const fetch = modalQue(step, modalOk())
    const result = await correr(ai, fetch)
    assert.equal(ai.calls.length, 1)
    assert.equal(fetch.calls.length, 1)
    assert.equal(result.kind, 'no_disponible')
    assert.equal(result.motivo, 'capacidad')
    assert.equal(result.llamadas[1].resultado, resultado)
    assert.equal(result.llamadas[1].status, status)
    sinDatos(result)
  })
}

for (const [nombre, step] of [['hangs', modalCuelga()], ['hangs in the body', modalCuelgaCuerpo()]]) {
  test(`Modal ${nombre}: cut at the deadline, 1 call, not available`, async () => {
    const fetch = modalQue(step, modalOk())
    const started = Date.now()
    const result = await correr(aiQue(waiCodigo(3040)), fetch, { deadline: Date.now() + 300 })
    assert.ok(Date.now() - started < 2000, `tardó ${Date.now() - started} ms con 300 de presupuesto`)
    assert.equal(fetch.calls.length, 1)
    assert.equal(result.kind, 'no_disponible')
    assert.equal(result.llamadas[1].resultado, 'timeout')
  })
}

test('a deadline that is not a finite number means no time: nothing is called, in any route', async () => {
  for (const deadline of [NaN, Infinity, -Infinity]) {
    for (const ruta of [undefined, { directoAModal: 'cupo' }, { sinModal: true }]) {
      const ai = aiQue(waiOk())
      const fetch = modalQue(modalOk())
      const result = await generarImagenLogo(LOGO, SETTINGS, deadline, { ai, fetch }, ruta)
      assert.equal(ai.calls.length, 0, String(deadline))
      assert.equal(fetch.calls.length, 0, String(deadline))
      assert.deepEqual(result, { kind: 'no_disponible', motivo: 'timeout', llamadas: [] }, String(deadline))
    }
  }
})

test('with the deadline gone, nothing is called', async () => {
  const ai = aiQue(waiOk())
  const fetch = modalQue(modalOk())
  const result = await correr(ai, fetch, { deadline: Date.now() - 1 })
  assert.equal(ai.calls.length, 0)
  assert.equal(fetch.calls.length, 0)
  assert.deepEqual(result, { kind: 'no_disponible', motivo: 'timeout', llamadas: [] })
})

// ─── Settings ───

test('the settings read every variable', () => {
  assert.deepEqual(SETTINGS, {
    modeloSimple: ENV.LOGO_MODELO_SIMPLE,
    modeloDetallado: ENV.LOGO_MODELO_DETALLADO,
    waiTimeoutMs: 200,
    modalUrl: ENV.MODAL_GENERAR_URL,
    modalKey: ENV.MODAL_KEY,
    modalSecret: ENV.MODAL_SECRET,
  })
})

test('a missing or wrong variable gives no settings', () => {
  for (const name of Object.keys(ENV)) {
    assert.equal(logoImageSettings({ ...ENV, [name]: undefined }), null, `sin ${name}`)
    assert.equal(logoImageSettings({ ...ENV, [name]: '   ' }), null, `${name} vacío`)
  }
  assert.equal(logoImageSettings({ ...ENV, LOGO_WAI_TIMEOUT_MS: '2147483647' }).waiTimeoutMs, 2147483647)
  for (const timeout of ['0', '-1', 'abc', '1.5', '10s', '2147483648', '99999999999999999999']) {
    assert.equal(logoImageSettings({ ...ENV, LOGO_WAI_TIMEOUT_MS: timeout }), null, timeout)
  }
  for (const url of [
    'http://cuenta--afterhours-logo-fluxschnell-generar.modal.run',
    `https://cuenta--afterhours-logo-fluxschnell-generar.modal.run?key=${ENV.MODAL_KEY}`,
    'https://cuenta--afterhours-logo-fluxschnell-generar.modal.run#x',
    `https://wk:${ENV.MODAL_SECRET}@cuenta--afterhours-logo-fluxschnell-generar.modal.run`,
    'no es una url',
  ]) {
    assert.equal(logoImageSettings({ ...ENV, MODAL_GENERAR_URL: url }), null, url)
  }
})

// ─── wrangler.toml ───

const TOML = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8').replace(/\r\n/g, '\n')

/** The lines of a [table] up to the next one, without comments. */
function tabla(nombre) {
  const lineas = TOML.split('\n')
  const inicio = lineas.indexOf(`[${nombre}]`)
  assert.ok(inicio >= 0, `falta [${nombre}] en wrangler.toml`)
  const fin = lineas.findIndex((linea, i) => i > inicio && linea.startsWith('['))
  return lineas.slice(inicio + 1, fin < 0 ? undefined : fin).filter((linea) => linea.trim() && !linea.trim().startsWith('#'))
}

test('wrangler.toml has the AI binding, the models of each detail and the timeout', () => {
  assert.deepEqual(tabla('ai'), ['binding = "AI"'])
  const vars = tabla('vars')
  assert.ok(vars.includes('LOGO_MODELO_SIMPLE = "@cf/black-forest-labs/flux-1-schnell"'))
  assert.ok(vars.includes('LOGO_MODELO_DETALLADO = "@cf/black-forest-labs/flux-1-schnell"'))
  assert.ok(vars.includes('LOGO_WAI_TIMEOUT_MS = "10000"'))
  const settings = logoImageSettings({
    LOGO_MODELO_SIMPLE: '@cf/black-forest-labs/flux-1-schnell',
    LOGO_MODELO_DETALLADO: '@cf/black-forest-labs/flux-1-schnell',
    LOGO_WAI_TIMEOUT_MS: '10000',
    MODAL_GENERAR_URL: ENV.MODAL_GENERAR_URL,
    MODAL_KEY: ENV.MODAL_KEY,
    MODAL_SECRET: ENV.MODAL_SECRET,
  })
  assert.equal(settings.waiTimeoutMs, 10000)
})

test('the keys of Modal are not in wrangler.toml', () => {
  for (const linea of TOML.split('\n')) {
    if (linea.trim().startsWith('#')) continue
    assert.doesNotMatch(linea, /MODAL_(KEY|SECRET)\s*=/, linea)
  }
})
