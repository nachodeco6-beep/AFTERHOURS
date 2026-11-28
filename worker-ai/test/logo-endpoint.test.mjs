// POST /logo end to end through the built Worker (W6, step 9): signature, Turnstile, the logo ledger on real SQLite,
// grids and /procesar. Every answer here is SIMULATED: Gemini, siteverify, the `AI` binding and Modal are spies written
// by hand (BOOK and test/support/modal.mjs are not the output of a model). The real calls are step 12b.
// test/limits.workerd.test.mjs repeats the logo counter on the real object, in workerd.
import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import worker, { LimitsDO } from '../dist/worker.js'
import { firmarLogo } from '../src/logo-token.ts'
import { limitsNamespace } from './support/sqlite-do.mjs'
import { LOGO } from './support/logo.mjs'
import {
  DH,
  descartada,
  entregable,
  GENERAR_URL,
  generado,
  IMAGEN_WAI,
  MODAL_KEY,
  MODAL_SECRET,
  procesado,
  PROCESAR_URL,
} from './support/modal.mjs'

const ORIGIN = 'http://localhost:5173'
const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify'
const CLIENT = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
const IP = '203.0.113.7'
const TURNSTILE = 'token-de-prueba-simulado'
const LOGO_SECRET = 'logo-signing-secret-no-real'
const IP_SECRET = 'ip-secret-no-real'
const TTL = 7 * 24 * 60 * 60 * 1000
const CONCEPT = 'Una cafetería brutalista junto al mar'
const NSFW = '8007: AiError: AiError: Input prompt contains NSFW content. (64488fe0-571f-486a-bd2b-71df19a4d010)'
const BOOK = {
  mood: 'urbano',
  pair_id: 62,
  palette_id: 'after-hours',
  concepts: ['Ruido de calle', 'La noche no pide permiso'],
  search_queries: ['neon alley', 'urban wall'],
  applications: ['web'],
  rationale: 'Texto de prueba, simulado.',
  logo: LOGO,
}
const TRES = [entregable(1, DH[0]), entregable(2, DH[1]), descartada(3, 'repetida'), entregable(4, DH[2])]
const NADA = [descartada(1, 'sin_simbolo'), descartada(2, 'rechazo_2a1'), descartada(3, 'toca_corte'), descartada(4, 'repetida')]

// ─── Harness ────────────────────────────────────────────────────────────────

const realFetch = globalThis.fetch
const realConsole = { log: console.log, error: console.error }
let env, namespace, doCalls, siteverify, siteverifyStep, gemini, generar, generarSteps, procesar, procesarSteps, ai, aiSteps, logs, errors

beforeEach(() => {
  namespace = limitsNamespace(LimitsDO, Date.now)
  doCalls = 0
  const countingNamespace = {
    idFromName: namespace.idFromName,
    get: (id) => {
      const stub = namespace.get(id)
      return { fetch: (url, init) => (doCalls++, stub.fetch(url, init)) }
    },
  }
  ai = {
    calls: [],
    async run(model, inputs) {
      ai.calls.push({ model, inputs })
      const step = aiSteps[ai.calls.length - 1]
      if (!step) throw new assert.AssertionError({ message: `llamada ${ai.calls.length} a Workers AI no esperada` })
      return step()
    },
  }
  env = {
    GEMINI_API_KEY: 'gemini-key-no-real',
    GEMINI_MODEL: 'model-main',
    ALLOWED_ORIGINS: ORIGIN,
    AI_TIMEOUT_BUDGET_MS: '3000',
    AI_ATTEMPT_TIMEOUT_MS: '1000',
    AI_MIN_ATTEMPT_MS: '5',
    AI_BACKOFF_BASE_MS: '1',
    AI_MAX_OUTPUT_TOKENS: '4096',
    FREE_PER_24H: '3',
    IP_PER_DAY: '10',
    GLOBAL_PER_DAY: '600',
    QUOTA_HOLD_MS: '10000',
    TURNSTILE_SECRET_KEY: 'turnstile-secret-no-real',
    IP_HASH_SECRET: IP_SECRET,
    LOGO_SIGNING_SECRET: LOGO_SECRET,
    LOGO_TOKEN_TTL_MS: String(TTL),
    LIMITS: countingNamespace,
    AI: ai,
    LOGO_MODELO_SIMPLE: '@cf/black-forest-labs/flux-1-schnell',
    LOGO_MODELO_DETALLADO: '@cf/black-forest-labs/flux-1-schnell',
    LOGO_WAI_TIMEOUT_MS: '500',
    MODAL_GENERAR_URL: GENERAR_URL,
    MODAL_PROCESAR_URL: PROCESAR_URL,
    MODAL_KEY,
    MODAL_SECRET,
    LOGO_MODELO_MODAL: 'black-forest-labs/FLUX.1-schnell',
    LOGO_MIN_OPCIONES: '3',
    LOGO_TIMEOUT_BUDGET_MS: '5000',
    LOGO_PER_24H: '1',
    LOGO_IP_PER_DAY: '10',
    LOGO_GLOBAL_PER_DAY: '300',
    LOGO_HOLD_MS: '10000',
  }
  siteverify = []
  siteverifyStep = () => Response.json({ success: true })
  gemini = []
  generar = []
  generarSteps = []
  procesar = []
  procesarSteps = []
  aiSteps = []
  logs = []
  errors = []
  console.log = (...args) => logs.push(args.join(' '))
  console.error = (...args) => errors.push(args.join(' '))
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    if (url === SITEVERIFY_URL) {
      siteverify.push(new URLSearchParams(init.body))
      return siteverifyStep()
    }
    if (url.startsWith('https://generativelanguage.googleapis.com/')) {
      gemini.push(url)
      return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(BOOK) }] } }], usageMetadata: {} })
    }
    const list = url === GENERAR_URL ? generar : url === PROCESAR_URL ? procesar : null
    if (list === null) throw new assert.AssertionError({ message: `fetch no esperado a ${url}` })
    list.push({ headers: new Headers(init.headers), body: JSON.parse(init.body) })
    const step = (url === GENERAR_URL ? generarSteps : procesarSteps)[list.length - 1]
    if (!step) throw new assert.AssertionError({ message: `llamada ${list.length} a ${url} no esperada` })
    return step()
  }
})

afterEach(() => {
  globalThis.fetch = realFetch
  console.log = realConsole.log
  console.error = realConsole.error
})

const call = (path, { method = 'POST', body, ip = IP, useEnv = env } = {}) =>
  worker.fetch(
    new Request(`https://w.example${path}`, {
      method,
      headers: { Origin: ORIGIN, ...(ip ? { 'CF-Connecting-IP': ip } : {}) },
      ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
    }),
    useEnv,
  )
const validToken = (logo = LOGO, { secret = LOGO_SECRET, now = Date.now(), ttl = TTL } = {}) => firmarLogo(logo, secret, now, ttl)
const askLogo = async (fields = {}, options) =>
  call('/logo', { body: { clientId: CLIENT, turnstileToken: TURNSTILE, logo: LOGO, logo_token: await validToken(), ...fields }, ...options })
const rows = (sql, ...bindings) => namespace.storage.sql.exec(sql, ...bindings).toArray()
const logoCalls = () => rows('SELECT COALESCE(SUM(calls), 0) AS n FROM logo_global_calls')[0].n
const textCalls = () => rows('SELECT COALESCE(SUM(calls), 0) AS n FROM global_calls')[0].n
const logoLogs = () => logs.map((line) => JSON.parse(line)).filter((line) => line.event === 'logo')

/** A fresh logo: the spies start counting again, with one Workers AI grid of 3 options. */
function oneGrid() {
  ai.calls = []
  generar = []
  procesar = []
  aiSteps = [() => ({ image: IMAGEN_WAI })]
  procesarSteps = [() => Response.json(procesado(TRES))]
}

async function assertError(res, httpStatus, code) {
  assert.equal(res.status, httpStatus)
  const body = await res.json()
  assert.equal(body.error.code, code)
  assert.ok(body.error.message.length > 10)
  return body
}

// ─── The happy path, from /generate ─────────────────────────────────────────

test('the logo_token of /generate opens /logo: 200 with the options and the logo quota', async () => {
  const gen = await call('/generate', { body: { concept: CONCEPT, clientId: CLIENT, turnstileToken: TURNSTILE } })
  assert.equal(gen.status, 200)
  const book = await gen.json()
  assert.match(book.logo_token, /^v1\.\d+\.[A-Za-z0-9_-]{43}$/)

  oneGrid()
  const res = await call('/logo', { body: { clientId: CLIENT, turnstileToken: TURNSTILE, logo: book.brandbook.logo, logo_token: book.logo_token } })
  assert.equal(res.status, 200)
  const body = await res.json()
  assert.deepEqual(Object.keys(body).sort(), ['backend', 'grillas', 'opciones', 'remaining', 'resetAt'])
  assert.equal(body.backend, 'workers-ai')
  assert.equal(body.grillas, 1)
  assert.deepEqual(body.opciones.map((o) => o.q), [1, 2, 4])
  assert.deepEqual(body.opciones.map((o) => o.dhash), [DH[0], DH[1], DH[2]])
  assert.equal(body.remaining, 0, 'LOGO_PER_24H = 1')
  assert.ok(Date.parse(body.resetAt) > Date.now() + 23 * 60 * 60 * 1000)
  assert.equal(siteverify.length, 2, 'un token de Turnstile por pedido')
  assert.deepEqual(ai.calls.map((c) => c.inputs.steps), [4])
  assert.deepEqual(procesar[0].body, { imagen: IMAGEN_WAI, detail: 'simple', texture: 'clean' })
})

test('the two ledgers do not touch each other: a logo spends no text attempt, and a brandbook no logo', async () => {
  oneGrid()
  assert.equal((await askLogo()).status, 200)
  const textQuota = await (await call(`/quota?clientId=${CLIENT}`, { method: 'GET' })).json()
  assert.deepEqual(textQuota, { remaining: 3, resetAt: null })
  assert.equal(textCalls(), 0)

  const gen = await call('/generate', { body: { concept: CONCEPT, clientId: OTHER, turnstileToken: TURNSTILE } })
  assert.equal(gen.status, 200)
  assert.equal((await gen.json()).remaining, 2)
  assert.equal(logoCalls(), 1, 'la generación de texto no suma al global de imágenes')
  oneGrid()
  const otherLogo = await askLogo({ clientId: OTHER })
  assert.equal(otherLogo.status, 200)
  assert.equal((await otherLogo.json()).remaining, 0)
})

// ─── The signature: nothing is called ───────────────────────────────────────

test('an altered, expired, foreign or missing logo_token is a 403 before Turnstile, the ledger or any image', async () => {
  const token = await validToken()
  const cases = {
    'subject cambiado': { logo: { ...LOGO, subject: 'a red dragon breathing fire' } },
    'detail cambiado': { logo: { ...LOGO, detail: 'detailed' } },
    'campo de más': { logo: { ...LOGO, prompt: 'anything I want' } },
    'sin logo': { logo: undefined },
    'sin token': { logo_token: undefined },
    'token de otro logo': { logo_token: await validToken({ ...LOGO, tagline: 'Otra cosa.' }) },
    'firmado con IP_HASH_SECRET': { logo_token: await validToken(LOGO, { secret: IP_SECRET }) },
    'vencido': { logo_token: await validToken(LOGO, { now: Date.now() - TTL - 1 }) },
    'basura': { logo_token: `${token}x` },
  }
  for (const [name, fields] of Object.entries(cases)) {
    const res = await askLogo(fields)
    await assertError(res, 403, 'logo_token_invalid')
    assert.equal(siteverify.length, 0, `${name}: sin Turnstile`)
    assert.equal(doCalls, 0, `${name}: sin el DO`)
    assert.equal(ai.calls.length + generar.length + procesar.length, 0, `${name}: sin imagen`)
  }
  assert.equal(rows('SELECT COUNT(*) AS n FROM logo_charges')[0].n, 0)
  assert.equal(logoLogs().length, 0)
  assert.equal(errors.length, Object.keys(cases).length)
  for (const line of errors) {
    const parsed = JSON.parse(line)
    assert.equal(parsed.event, 'logo_token_invalid')
    assert.ok(['logo', 'token', 'vencido', 'firma'].includes(parsed.reason), line)
    assert.ok(!line.includes(LOGO.subject) && !line.includes(token))
  }
})

test('a refused Turnstile is a 403 without a reservation or an image', async () => {
  siteverifyStep = () => Response.json({ success: false, 'error-codes': ['invalid-input-response'] })
  await assertError(await askLogo(), 403, 'captcha_failed')
  assert.equal(siteverify.length, 1)
  assert.equal(siteverify[0].get('response'), TURNSTILE)
  assert.equal(rows('SELECT COUNT(*) AS n FROM logo_charges')[0].n, 0)
  assert.equal(logoCalls(), 0)
  assert.equal(ai.calls.length, 0)
})

test('a request without a valid clientId is a 400 that calls nothing', async () => {
  await assertError(await askLogo({ clientId: 'no-es-uuid' }), 400, 'invalid_params')
  await assertError(await call('/logo', { body: '[1, 2]' }), 400, 'invalid_params')
  await assertError(await call('/logo', { body: 'no es json' }), 400, 'invalid_params')
  assert.equal(siteverify.length + doCalls + ai.calls.length, 0)
})

test('/logo only takes POST', async () => {
  await assertError(await call('/logo', { method: 'GET' }), 405, 'method_not_allowed')
})

// ─── The logo ledger ────────────────────────────────────────────────────────

test('the second logo of the day is a 429 and asks for no image', async () => {
  oneGrid()
  assert.equal((await askLogo()).status, 200)
  const body = await assertError(await askLogo(), 429, 'quota_exceeded')
  assert.equal(body.remaining, 0)
  assert.equal(ai.calls.length, 1)
})

test('a reservation sets aside 3 image calls and settling gives back the unused ones', async () => {
  let duringTheCall = null
  aiSteps = [
    () => {
      duringTheCall = logoCalls()
      return { image: IMAGEN_WAI }
    },
  ]
  procesarSteps = [() => Response.json(procesado(TRES))]
  assert.equal((await askLogo()).status, 200)
  assert.equal(duringTheCall, 3)
  assert.equal(logoCalls(), 1)
})

test('the global cap counts image calls: a worst-case logo closes a cap of 3', async () => {
  env.LOGO_GLOBAL_PER_DAY = '3'
  env.LOGO_MIN_OPCIONES = '4'
  aiSteps = [() => {
    throw new Error(NSFW)
  }]
  generarSteps = [() => Response.json(generado()), () => Response.json(generado())]
  procesarSteps = [() => Response.json(procesado(TRES)), () => Response.json(procesado([entregable(1, DH[5])]))]
  const res = await askLogo()
  assert.equal(res.status, 200)
  assert.equal((await res.json()).opciones.length, 4)
  assert.equal(logoCalls(), 3)
  await assertError(await askLogo({ clientId: OTHER }), 429, 'global_limit')
})

test('a logo without options is a 502 that spends no attempt, but its image calls count', async () => {
  aiSteps = [() => ({ image: IMAGEN_WAI }), () => ({ image: IMAGEN_WAI })]
  procesarSteps = [() => Response.json(procesado(NADA)), () => Response.json(procesado(NADA))]
  const body = await assertError(await askLogo(), 502, 'ai_invalid_output')
  assert.equal(body.remaining, 1)
  assert.equal(logoCalls(), 2)
  assert.equal(rows('SELECT COUNT(*) AS n FROM logo_charges')[0].n, 0)
  oneGrid()
  assert.equal((await askLogo()).status, 200, 'el intento sigue disponible')
})

test('no image is a 503 and a malformed request of ours a 500; neither spends the attempt', async () => {
  aiSteps = [() => {
    throw new Error(NSFW)
  }]
  generarSteps = [() => Response.json({ error: 'interno' }, { status: 500 })]
  const unavailable = await assertError(await askLogo(), 503, 'ai_unavailable')
  assert.equal(unavailable.remaining, 1)
  assert.equal(logoCalls(), 2)

  ai.calls = []
  aiSteps = [() => {
    throw new Error('5006: AiError: Bad input (c7896e83)')
  }]
  const ours = await assertError(await askLogo(), 500, 'ai_unavailable')
  assert.equal(ours.remaining, 1)
  assert.equal(generar.length, 1, 'el 5006 no va a Modal')
})

// ─── Configuration ──────────────────────────────────────────────────────────

test('missing or useless logo settings are reported by name, without calling anything', async () => {
  const cases = {
    LOGO_SIGNING_SECRET: [' '],
    LOGO_TOKEN_TTL_MS: ['0', 'siete días'],
    LOGO_GLOBAL_PER_DAY: ['2', '0'],
    LOGO_HOLD_MS: ['5000', '4999'],
    LOGO_PER_24H: ['0'],
    LOGO_IP_PER_DAY: [''],
    MODAL_PROCESAR_URL: ['http://cuenta--procesar.modal.run'],
    LOGO_MIN_OPCIONES: ['5'],
    LOGO_MODELO_MODAL: [''],
    MODAL_SECRET: [undefined],
  }
  for (const [name, values] of Object.entries(cases)) {
    for (const value of values) {
      const res = await askLogo({}, { useEnv: { ...env, [name]: value } })
      const body = await assertError(res, 500, 'missing_config')
      assert.match(body.error.message, new RegExp(`\\b${name}\\b`), `${name}=${value}`)
    }
  }
  const noAi = await assertError(await askLogo({}, { useEnv: { ...env, AI: undefined } }), 500, 'missing_config')
  assert.match(noAi.error.message, /\bAI\b/)
  assert.equal(siteverify.length + doCalls + ai.calls.length + generar.length + procesar.length, 0)
})

test('/generate needs LOGO_SIGNING_SECRET and LOGO_TOKEN_TTL_MS too', async () => {
  for (const name of ['LOGO_SIGNING_SECRET', 'LOGO_TOKEN_TTL_MS']) {
    const res = await call('/generate', { body: { concept: CONCEPT, clientId: CLIENT, turnstileToken: TURNSTILE }, useEnv: { ...env, [name]: '' } })
    const body = await assertError(res, 500, 'missing_config')
    assert.match(body.error.message, new RegExp(name))
  }
  assert.equal(gemini.length, 0)
})

// ─── Log ────────────────────────────────────────────────────────────────────

test('one log line per logo, without the concept, the logo, the token, the clientId, the IP, a URL, a key or an SVG', async () => {
  aiSteps = [() => {
    throw new Error(NSFW)
  }]
  generarSteps = [() => Response.json(generado()), () => Response.json(generado())]
  procesarSteps = [() => Response.json(procesado([entregable(1, DH[0])])), () => Response.json(procesado(TRES))]
  const token = await validToken()
  const res = await askLogo({ logo_token: token })
  assert.equal(res.status, 200)
  const [line, ...rest] = logoLogs()
  assert.equal(rest.length, 0)
  assert.equal(line.outcome, 'ok')
  assert.equal(line.backend, 'modal')
  assert.equal(line.grillas, 2)
  assert.equal(line.opciones, 3)
  assert.equal(line.llamadas_imagen, 3)
  assert.equal(line.charged, true)
  assert.equal(line.global_calls_today, 3)
  assert.equal(line.llamadas.length, 5)
  const text = logs.join('\n') + errors.join('\n')
  for (const secret of [CONCEPT, LOGO.subject, LOGO.brand_name, LOGO.tagline, token, CLIENT, IP, GENERAR_URL, PROCESAR_URL, MODAL_KEY, MODAL_SECRET, LOGO_SECRET, '<svg']) {
    assert.ok(!text.includes(secret), `el log incluye ${secret}`)
  }
})
