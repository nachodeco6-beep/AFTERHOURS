// POST /logo-nombre end to end through the built Worker (W6, step 12c): signature, Turnstile, the `nombre` ledger on real
// SQLite and the 4 calls to /nombre. Every answer here is SIMULATED: siteverify and Modal are spies written by hand
// (nombreModal in test/support/modal.mjs is not the output of the real endpoint). The real call is step 12b.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, test } from 'node:test'
import worker, { LimitsDO } from '../dist/worker.js'
import { firmarLogo } from '../src/logo-token.ts'
import { limitsNamespace } from './support/sqlite-do.mjs'
import { LOGO } from './support/logo.mjs'
import { MODAL_KEY, MODAL_SECRET, nombreModal, NOMBRE_URL } from './support/modal.mjs'

const ORIGIN = 'http://localhost:5173'
const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify'
const CLIENT = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
const IP = '203.0.113.7'
const TURNSTILE = 'token-de-prueba-simulado'
const LOGO_SECRET = 'logo-signing-secret-no-real'
const IP_SECRET = 'ip-secret-no-real'
const TTL = 7 * 24 * 60 * 60 * 1000
const PAR_TITULAR = 2
const PAR_TEXTO = 33

// ─── Harness ────────────────────────────────────────────────────────────────

const realFetch = globalThis.fetch
const realConsole = { log: console.log, error: console.error }
let env, namespace, doCalls, siteverify, modal, modalStep, logs, errors

/** The default answer of Modal: what each role of the request would get back. */
const respuestaNormal = (body) => Response.json(nombreModal(body.rol, body.texto, body.tratamiento ?? null))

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
  env = {
    ALLOWED_ORIGINS: ORIGIN,
    TURNSTILE_SECRET_KEY: 'turnstile-secret-no-real',
    IP_HASH_SECRET: IP_SECRET,
    LOGO_SIGNING_SECRET: LOGO_SECRET,
    LOGO_TOKEN_TTL_MS: String(TTL),
    LIMITS: countingNamespace,
    MODAL_NOMBRE_URL: NOMBRE_URL,
    MODAL_KEY,
    MODAL_SECRET,
    NOMBRE_PER_24H: '2',
    NOMBRE_IP_PER_DAY: '10',
    NOMBRE_GLOBAL_PER_DAY: '300',
    NOMBRE_TIMEOUT_BUDGET_MS: '2000',
    // The budget plus the 5 s of margin the nombre ledger asks for.
    NOMBRE_HOLD_MS: '7000',
  }
  siteverify = []
  modal = []
  modalStep = (body) => respuestaNormal(body)
  logs = []
  errors = []
  console.log = (...args) => logs.push(args.join(' '))
  console.error = (...args) => errors.push(args.join(' '))
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    if (url === SITEVERIFY_URL) {
      siteverify.push(new URLSearchParams(init.body))
      return Response.json({ success: true })
    }
    if (url !== NOMBRE_URL) throw new assert.AssertionError({ message: `fetch no esperado a ${url}` })
    const body = JSON.parse(init.body)
    modal.push({ headers: new Headers(init.headers), body, url })
    return modalStep(body, modal.length)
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
const askNombre = async (fields = {}, options) =>
  call('/logo-nombre', {
    body: { clientId: CLIENT, turnstileToken: TURNSTILE, logo: LOGO, logo_token: await validToken(), par_titular: PAR_TITULAR, par_texto: PAR_TEXTO, ...fields },
    ...options,
  })
const rows = (sql, ...bindings) => namespace.storage.sql.exec(sql, ...bindings).toArray()
const nombreCalls = () => rows('SELECT COALESCE(SUM(calls), 0) AS n FROM nombre_global_calls')[0].n
const nombreCharged = () => rows('SELECT COUNT(*) AS n FROM nombre_charges WHERE charged = 1')[0].n
const nombreLogs = () => logs.map((line) => JSON.parse(line)).filter((line) => line.event === 'logo_nombre')
// The name and the name of the seal have the same text: the treatment tells them apart (the seal is always mayusculas-amplio)
const PEDIDO_DE = {
  nombre: [LOGO.brand_name, 'mayusculas-ajustado'],
  tagline: [LOGO.tagline, null],
  sello_nombre: [LOGO.brand_name, 'mayusculas-amplio'],
  sello: [LOGO.texto_sello, 'mayusculas-amplio'],
}
const porRol = (rol) => modal.find((m) => m.body.texto === PEDIDO_DE[rol][0] && (m.body.tratamiento ?? null) === PEDIDO_DE[rol][1])

async function assertError(res, httpStatus, code) {
  assert.equal(res.status, httpStatus)
  const body = await res.json()
  assert.equal(body.error.code, code)
  assert.ok(body.error.message.length > 10)
  return body
}

// ─── The happy path ─────────────────────────────────────────────────────────

test('200: the 4 texts come from the signed brief, each with the role and treatment that `textos` says', async () => {
  const res = await askNombre()
  assert.equal(res.status, 200)
  const body = await res.json()
  assert.deepEqual(Object.keys(body).sort(), ['nombre', 'remaining', 'resetAt', 'sello', 'sello_nombre', 'tagline'])
  assert.equal(modal.length, 4)
  // logo_plantillas.json: nombre = titular + tratamiento, tagline = texto + como viene, sello y su nombre = titular en mayusculas-amplio
  assert.deepEqual(porRol('nombre').body, { par: PAR_TITULAR, texto: 'Taller Nocturno', rol: 'titular', tratamiento: 'mayusculas-ajustado' })
  assert.deepEqual(porRol('tagline').body, { par: PAR_TEXTO, texto: 'Ruido de calle, luz de sodio.', rol: 'texto' })
  assert.deepEqual(porRol('sello_nombre').body, { par: PAR_TITULAR, texto: 'Taller Nocturno', rol: 'titular', tratamiento: 'mayusculas-amplio' })
  assert.deepEqual(porRol('sello').body, { par: PAR_TITULAR, texto: 'ABIERTO DE NOCHE', rol: 'titular', tratamiento: 'mayusculas-amplio' })
  assert.equal(body.nombre.texto, 'Taller Nocturno')
  assert.equal(body.tagline.tratamiento, null)
  assert.equal(body.sello_nombre.tratamiento, 'mayusculas-amplio')
  assert.equal(body.sello.tratamiento, 'mayusculas-amplio')
  assert.equal(body.remaining, 1, 'NOMBRE_PER_24H = 2')
  assert.ok(Date.parse(body.resetAt) > Date.now() + 23 * 60 * 60 * 1000)
  assert.equal(siteverify.length, 1)
  assert.equal(siteverify[0].get('response'), TURNSTILE)
})

test('the Modal keys travel only in headers; the URL and the bodies carry no secret', async () => {
  await askNombre()
  for (const m of modal) {
    assert.equal(m.url, NOMBRE_URL)
    assert.equal(m.headers.get('Modal-Key'), MODAL_KEY)
    assert.equal(m.headers.get('Modal-Secret'), MODAL_SECRET)
    assert.equal(m.headers.get('Content-Type'), 'application/json')
    const crudo = JSON.stringify(m.body)
    assert.ok(!crudo.includes(MODAL_KEY) && !crudo.includes(MODAL_SECRET) && !crudo.includes(TURNSTILE) && !crudo.includes(CLIENT))
  }
  assert.ok(!NOMBRE_URL.includes(MODAL_KEY) && !NOMBRE_URL.includes(MODAL_SECRET))
})

test('extra fields in the body are ignored, as /logo does: Modal always gets the text of the signed brief', async () => {
  const res = await askNombre({
    texto: 'TEXTO LIBRE QUE NO ES DEL BRIEF',
    tratamiento: 'minusculas-normal',
    rol: 'texto',
    par: 7,
    brand_name: 'Otro nombre',
    nombre: { texto: 'x' },
  })
  assert.equal(res.status, 200)
  assert.equal(modal.length, 4)
  assert.deepEqual(modal.map((m) => m.body.texto).sort(), ['ABIERTO DE NOCHE', 'Ruido de calle, luz de sodio.', 'Taller Nocturno', 'Taller Nocturno'])
  assert.ok(modal.every((m) => !JSON.stringify(m.body).includes('TEXTO LIBRE') && !JSON.stringify(m.body).includes('Otro nombre')))
  assert.deepEqual(porRol('nombre').body, { par: PAR_TITULAR, texto: 'Taller Nocturno', rol: 'titular', tratamiento: 'mayusculas-ajustado' })
})

test('the answer keeps only what armarLogo uses: no fuente, versiones, ms or metricas.caja', async () => {
  const body = await (await askNombre()).json()
  for (const rol of ['nombre', 'tagline', 'sello_nombre', 'sello']) {
    assert.deepEqual(Object.keys(body[rol]).sort(), ['fill_rule', 'glifos', 'metricas', 'texto', 'tratamiento', 'unidades_em'], rol)
    assert.deepEqual(Object.keys(body[rol].metricas).sort(), ['alto_mayuscula', 'avance'], rol)
    assert.equal(body[rol].unidades_em, 1000)
    assert.deepEqual(body[rol].glifos[0], { texto: body[rol].glifos[0].texto, x: 0, avance: 600, d: 'M0 0L500 0L500 -700L0 -700Z' })
    assert.equal(body[rol].glifos[1].d, null)
  }
})

test('the 4 calls go out together, not one after the other', async () => {
  let inFlight = 0
  let peak = 0
  modalStep = async (body) => {
    peak = Math.max(peak, ++inFlight)
    await new Promise((r) => setTimeout(r, 30))
    inFlight--
    return respuestaNormal(body)
  }
  assert.equal((await askNombre()).status, 200)
  assert.equal(peak, 4)
})

// ─── The signature: nothing is called ───────────────────────────────────────

test('an altered, expired, foreign or missing logo_token is a 403 before Turnstile, the ledger or Modal', async () => {
  const token = await validToken()
  const cases = {
    'subject cambiado': { logo: { ...LOGO, subject: 'a red dragon breathing fire' } },
    'tagline cambiado': { logo: { ...LOGO, tagline: 'Otra cosa.' } },
    'texto_sello cambiado': { logo: { ...LOGO, texto_sello: 'OTRO SELLO' } },
    'campo de más': { logo: { ...LOGO, prompt: 'anything I want' } },
    'sin logo': { logo: undefined },
    'sin token': { logo_token: undefined },
    'token de otro logo': { logo_token: await validToken({ ...LOGO, tagline: 'Otra cosa.' }) },
    'firmado con IP_HASH_SECRET': { logo_token: await validToken(LOGO, { secret: IP_SECRET }) },
    vencido: { logo_token: await validToken(LOGO, { now: Date.now() - TTL - 1 }) },
    basura: { logo_token: `${token}x` },
  }
  for (const [name, fields] of Object.entries(cases)) {
    const res = await askNombre(fields)
    await assertError(res, 403, 'logo_token_invalid')
    assert.equal(siteverify.length, 0, `${name}: sin Turnstile`)
    assert.equal(doCalls, 0, `${name}: sin el DO`)
    assert.equal(modal.length, 0, `${name}: sin Modal`)
  }
  assert.equal(rows('SELECT COUNT(*) AS n FROM nombre_charges')[0].n, 0)
  assert.equal(nombreLogs().length, 0)
  assert.equal(errors.length, Object.keys(cases).length)
  for (const line of errors) {
    const parsed = JSON.parse(line)
    assert.equal(parsed.event, 'logo_token_invalid')
    assert.ok(['logo', 'token', 'vencido', 'firma'].includes(parsed.reason), line)
    assert.ok(!line.includes(LOGO.subject) && !line.includes(token))
  }
})

test('a refused Turnstile is a 403 without a reservation or a call to Modal', async () => {
  globalThis.fetch = async (input, init) => {
    if (String(input) === SITEVERIFY_URL) {
      siteverify.push(new URLSearchParams(init.body))
      return Response.json({ success: false, 'error-codes': ['invalid-input-response'] })
    }
    throw new assert.AssertionError({ message: `fetch no esperado a ${input}` })
  }
  await assertError(await askNombre(), 403, 'captcha_failed')
  assert.equal(siteverify.length, 1)
  assert.equal(rows('SELECT COUNT(*) AS n FROM nombre_charges')[0].n, 0)
  assert.equal(nombreCalls(), 0)
})

// ─── Bad requests ───────────────────────────────────────────────────────────

test('a request without a valid clientId is a 400 that calls nothing', async () => {
  await assertError(await askNombre({ clientId: 'no-es-uuid' }), 400, 'invalid_params')
  await assertError(await call('/logo-nombre', { body: '[1, 2]' }), 400, 'invalid_params')
  await assertError(await call('/logo-nombre', { body: 'no es json' }), 400, 'invalid_params')
  assert.equal(siteverify.length + doCalls + modal.length, 0)
})

test('par_titular and par_texto have to be ids of TYPE_PAIRS: anything else is a 400 that calls nothing', async () => {
  const malos = [undefined, null, 0, -1, 63, 1000, 2.5, '2', true, [2], {}]
  for (const campo of ['par_titular', 'par_texto']) {
    for (const valor of malos) {
      await assertError(await askNombre({ [campo]: valor }), 400, 'invalid_params')
    }
  }
  for (const ok of [1, 62]) assert.equal((await askNombre({ par_titular: ok, par_texto: ok, clientId: crypto.randomUUID() })).status, 200)
  assert.equal(modal.length, 8, 'solo los dos pedidos buenos llamaron a Modal (4 llamadas cada uno)')
})

test('/logo-nombre only takes POST', async () => {
  await assertError(await call('/logo-nombre', { method: 'GET' }), 405, 'method_not_allowed')
})

// ─── The nombre ledger ──────────────────────────────────────────────────────

test('the 3rd request of a browser is a 429 and calls nothing; the other ledgers stay empty', async () => {
  assert.equal((await askNombre()).status, 200)
  assert.equal((await askNombre()).status, 200)
  const antes = modal.length
  const body = await assertError(await askNombre(), 429, 'quota_exceeded')
  assert.equal(body.remaining, 0)
  assert.equal(modal.length, antes)
  assert.equal(rows('SELECT COUNT(*) AS n FROM logo_charges')[0].n, 0, 'no gasta intentos de /logo')
  assert.equal(rows('SELECT COUNT(*) AS n FROM charges')[0].n, 0, 'ni de texto')
  assert.equal((await askNombre({ clientId: OTHER })).status, 200, 'otro navegador tiene los suyos')
})

test('a reservation sets aside 4 calls, settling keeps the 4 that were made, and only a good answer is charged', async () => {
  let duranteLaLlamada = null
  modalStep = (body) => {
    duranteLaLlamada ??= nombreCalls()
    return respuestaNormal(body)
  }
  assert.equal((await askNombre()).status, 200)
  assert.equal(duranteLaLlamada, 4)
  assert.equal(nombreCalls(), 4)
  assert.equal(nombreCharged(), 1)
})

test('the global cap counts calls: a cap of 4 closes after one request, and a cap below 4 is a missing_config', async () => {
  env.NOMBRE_GLOBAL_PER_DAY = '4'
  assert.equal((await askNombre()).status, 200)
  await assertError(await askNombre({ clientId: OTHER }), 429, 'global_limit')
  assert.equal(modal.length, 4)
  env.NOMBRE_GLOBAL_PER_DAY = '3'
  const body = await assertError(await askNombre(), 500, 'missing_config')
  assert.match(body.error.message, /NOMBRE_GLOBAL_PER_DAY/)
})

test('the IP cap is its own: the 3rd request from one IP, with different browsers, is a 429', async () => {
  env.NOMBRE_IP_PER_DAY = '2'
  assert.equal((await askNombre({ clientId: CLIENT })).status, 200)
  assert.equal((await askNombre({ clientId: OTHER })).status, 200)
  await assertError(await askNombre({ clientId: '33333333-3333-4333-8333-333333333333' }), 429, 'quota_exceeded')
  assert.equal((await askNombre({ clientId: '33333333-3333-4333-8333-333333333333' }, { ip: '198.51.100.9' })).status, 200)
})

// ─── Errors of Modal: classified, and none of them is charged ───────────────

test('glifo_faltante from Modal is a 502 ai_invalid_output: not charged, the 4 calls still count', async () => {
  modalStep = (body) =>
    body.rol === 'texto'
      ? Response.json({ error: 'glifo_faltante', detalle: 'la fuente X no tiene 1 de los caracteres del texto', faltan: ['中'] }, { status: 400 })
      : respuestaNormal(body)
  const body = await assertError(await askNombre(), 502, 'ai_invalid_output')
  assert.equal(body.remaining, 2, 'no se descontó el intento')
  assert.equal(nombreCharged(), 0)
  assert.equal(nombreCalls(), 4)
  assert.ok(!JSON.stringify(body).includes('中'))
})

test('another 400 from Modal is our error: 500 ai_unavailable, not charged', async () => {
  for (const error of ['par', 'tratamiento', 'campo_extra:rol', 'tipo:par', 'rol', 'algo raro con espacios']) {
    modalStep = (body) => (body.rol === 'titular' ? Response.json({ error, detalle: 'x' }, { status: 400 }) : respuestaNormal(body))
    await assertError(await askNombre({ clientId: crypto.randomUUID() }), 500, 'ai_unavailable')
  }
  assert.equal(nombreCharged(), 0)
})

test('a 5xx, a network error, a timeout or an unusable answer is a 503 ai_unavailable, not charged', async () => {
  const fallas = {
    '503 de Modal': () => new Response('upstream', { status: 503 }),
    '401 de proxy auth': () => new Response('no', { status: 401 }),
    red: () => Promise.reject(new TypeError('network')),
    'json roto': () => new Response('no es json', { status: 200 }),
    'sin glifos': (b) => Response.json(nombreModal(b.rol, b.texto, b.tratamiento ?? null, { glifos: [] })),
    'sin tinta': (b) => Response.json(nombreModal(b.rol, b.texto, b.tratamiento ?? null, { glifos: [{ texto: 'x', x: 0, avance: 600, d: null }] })),
    'unidades_em 1024': (b) => Response.json(nombreModal(b.rol, b.texto, b.tratamiento ?? null, { unidades_em: 1024 })),
    'fill_rule evenodd': (b) => Response.json(nombreModal(b.rol, b.texto, b.tratamiento ?? null, { fill_rule: 'evenodd' })),
    'alto_mayuscula nulo': (b) => Response.json(nombreModal(b.rol, b.texto, b.tratamiento ?? null, { metricas: { alto_mayuscula: null, avance: 900 } })),
    'avance cero': (b) => Response.json(nombreModal(b.rol, b.texto, b.tratamiento ?? null, { metricas: { alto_mayuscula: 700, avance: 0 } })),
    'otro rol': (b) => Response.json(nombreModal('titular', b.texto, b.tratamiento ?? null)),
    'glifo sin d ni texto': (b) => Response.json(nombreModal(b.rol, b.texto, b.tratamiento ?? null, { glifos: [{ x: 0 }] })),
  }
  for (const [name, falla] of Object.entries(fallas)) {
    // Only the tagline fails: one broken call is enough to throw the logo away, so the other three cannot make it pass.
    modalStep = (body) => (body.rol === 'texto' ? falla(body) : respuestaNormal(body))
    const body = await assertError(await askNombre({ clientId: crypto.randomUUID() }), 503, 'ai_unavailable')
    assert.ok(!('nombre' in body), name)
  }
  assert.equal(nombreCharged(), 0)
})

test('a call that never answers is cut at NOMBRE_TIMEOUT_BUDGET_MS and is a 503, not charged', async () => {
  env.NOMBRE_TIMEOUT_BUDGET_MS = '150'
  env.NOMBRE_HOLD_MS = '5150'
  modalStep = (body) => (body.rol === 'texto' ? new Promise(() => {}) : respuestaNormal(body))
  const t0 = Date.now()
  await assertError(await askNombre(), 503, 'ai_unavailable')
  assert.ok(Date.now() - t0 < 1500, 'cortó cerca del presupuesto')
  assert.equal(nombreCharged(), 0)
  const [linea] = nombreLogs()
  assert.deepEqual(linea.llamadas.map((l) => l.resultado).sort(), ['ok', 'ok', 'ok', 'timeout'])
})

test('an answer with another treatment than the one asked is unusable: the seal is ALWAYS mayusculas-amplio, not charged', async () => {
  const otroTratamiento = { 'el sello': ['ABIERTO DE NOCHE', 'minusculas-normal'], 'el nombre del sello': ['Taller Nocturno', 'titulo-normal'] }
  for (const [name, [texto, tratamiento]] of Object.entries(otroTratamiento)) {
    modalStep = (body) =>
      body.texto === texto && body.tratamiento === 'mayusculas-amplio'
        ? Response.json(nombreModal(body.rol, body.texto, tratamiento))
        : respuestaNormal(body)
    const body = await assertError(await askNombre({ clientId: crypto.randomUUID() }), 503, 'ai_unavailable')
    assert.ok(!('sello' in body), name)
  }
  assert.equal(nombreCharged(), 0)
})

// ─── Configuration ──────────────────────────────────────────────────────────

test('missing or useless settings are reported by name, never by value, before anything is called', async () => {
  const roto = [
    ['MODAL_NOMBRE_URL', undefined],
    ['MODAL_NOMBRE_URL', 'http://cuenta--nombre.modal.run'],
    ['MODAL_NOMBRE_URL', `${NOMBRE_URL}?key=${MODAL_KEY}`],
    ['MODAL_KEY', undefined],
    ['MODAL_SECRET', ''],
    ['NOMBRE_PER_24H', 'dos'],
    ['NOMBRE_IP_PER_DAY', '0'],
    ['NOMBRE_GLOBAL_PER_DAY', undefined],
    ['NOMBRE_TIMEOUT_BUDGET_MS', undefined],
    ['NOMBRE_HOLD_MS', '2000'],
    ['NOMBRE_HOLD_MS', '6999'], // el presupuesto (2000) más el margen (5000) menos 1 ms: la reserva vencería en plena llamada
    ['LOGO_SIGNING_SECRET', undefined],
    ['TURNSTILE_SECRET_KEY', undefined],
    ['LIMITS', undefined],
  ]
  for (const [name, value] of roto) {
    const useEnv = { ...env, [name]: value }
    const body = await assertError(await askNombre({}, { useEnv }), 500, 'missing_config')
    assert.match(body.error.message, new RegExp(name), `${name}=${value}`)
    assert.ok(!JSON.stringify(body).includes(MODAL_KEY) && !JSON.stringify(body).includes(MODAL_SECRET))
  }
  assert.equal(siteverify.length + modal.length + doCalls, 0)
})

// ─── Log ────────────────────────────────────────────────────────────────────

test('one clean log line per request that reached Modal: no text, token, clientId, IP, URL or key', async () => {
  await askNombre()
  modalStep = () => new Response('x', { status: 503 })
  await askNombre({ clientId: OTHER })
  const lineas = nombreLogs()
  assert.equal(lineas.length, 2)
  assert.equal(lineas[0].outcome, 'ok')
  assert.equal(lineas[0].charged, true)
  assert.equal(lineas[0].global_calls_today, 4)
  assert.deepEqual(lineas[0].llamadas.map((l) => l.rol), ['nombre', 'tagline', 'sello_nombre', 'sello'])
  assert.deepEqual(lineas[0].llamadas.map((l) => l.resultado), ['ok', 'ok', 'ok', 'ok'])
  assert.equal(lineas[1].outcome, 'no_disponible')
  assert.equal(lineas[1].charged, false)
  const todo = logs.concat(errors).join('\n')
  for (const prohibido of [LOGO.brand_name, LOGO.tagline, LOGO.texto_sello, LOGO.subject, CLIENT, OTHER, IP, NOMBRE_URL, MODAL_KEY, MODAL_SECRET, TURNSTILE, LOGO_SECRET, IP_SECRET]) {
    assert.ok(!todo.includes(prohibido), `el log no puede llevar ${prohibido}`)
  }
})

test('the glifo_faltante characters stay out of the log too', async () => {
  modalStep = (body) =>
    body.rol === 'texto' ? Response.json({ error: 'glifo_faltante', detalle: 'x', faltan: ['中'] }, { status: 400 }) : respuestaNormal(body)
  await askNombre()
  assert.ok(!logs.concat(errors).join('\n').includes('中'))
  assert.equal(nombreLogs()[0].llamadas.find((l) => l.rol === 'tagline').codigo, 'glifo_faltante')
})

// ─── The router ─────────────────────────────────────────────────────────────

test('/ lists /logo-nombre and the 404 names it', async () => {
  const status = await (await call('/', { method: 'GET', ip: null })).json()
  assert.deepEqual(status.endpoints, ['/generate', '/quota', '/logo', '/logo-nombre'])
  const body = await assertError(await call('/nada'), 404, 'not_found')
  assert.match(body.error.message, /\/logo-nombre/)
})

// ─── The numbers of wrangler.toml are numbers the Worker accepts ────────────

test('the NOMBRE_ variables of wrangler.toml pass the rules of the Worker: a request with them is not a missing_config', async () => {
  const toml = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8')
  const vars = Object.fromEntries(
    [...toml.matchAll(/^(NOMBRE_[A-Z_0-9]+)\s*=\s*"(\d+)"/gm)].map(([, name, value]) => [name, value]),
  )
  assert.deepEqual(Object.keys(vars).sort(), ['NOMBRE_GLOBAL_PER_DAY', 'NOMBRE_HOLD_MS', 'NOMBRE_IP_PER_DAY', 'NOMBRE_PER_24H', 'NOMBRE_TIMEOUT_BUDGET_MS'])
  const useEnv = { ...env, ...vars }
  const res = await askNombre({}, { useEnv })
  assert.equal(res.status, 200, JSON.stringify(await res.clone().json()))
  assert.equal((await res.json()).remaining, Number(vars.NOMBRE_PER_24H) - 1)
  assert.ok(Number(vars.NOMBRE_HOLD_MS) >= Number(vars.NOMBRE_TIMEOUT_BUDGET_MS) + 5000, 'la reserva dura más que el presupuesto más el margen')
  assert.ok(Number(vars.NOMBRE_GLOBAL_PER_DAY) >= 4)
})
