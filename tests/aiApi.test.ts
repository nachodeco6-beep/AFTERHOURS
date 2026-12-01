import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mock, test } from 'node:test'
import type { Brandbook, LogoNombreRequest, LogoRequest } from '../shared/types.ts'
import {
  AI_CLIENT_TIMEOUT_MS,
  AiFailure,
  CLIENT_ID_KEY,
  generate,
  generateLogo,
  generateLogoNombre,
  getClientId,
  getQuota,
  isUsableBrandbook,
  LOGO_CLIENT_TIMEOUT_MS,
  NOMBRE_CLIENT_TIMEOUT_MS,
  tokenVenceEn,
  type AiTransport,
} from '../src/lib/aiApi.ts'
import { topeNodosDe } from '../src/lib/logoShape.ts'
import type { KeyValue } from '../src/lib/saved.ts'
import { contornosReales, LOGO_BRIEF, opcionReal } from './helpers.ts'

// A fake Worker answer for the fetch fake below: these tests never call a model.
const brandbook: Brandbook = {
  mood: 'urbano',
  pair_id: 1,
  palette_id: 'after-hours',
  concepts: ['frase uno', 'frase dos'],
  search_queries: ['night street', 'neon sign'],
  applications: ['web', 'social'],
  rationale: 'porque sí',
}
const metrics = { model: 'test-model', latency_ms: 10, tokens_in: 1, tokens_out: 2, tokens_thoughts: 1 }
const okBody = { brandbook, ...metrics, remaining: 2, resetAt: '2026-11-11T00:00:00Z' }
const request = { concept: 'bar de vinos naturales', clientId: '123e4567-e89b-42d3-a456-426614174000', turnstileToken: 'tok-1' }

function respond(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => {
      if (body === undefined) throw new SyntaxError('not JSON')
      return body
    },
  } as unknown as Response
}

/** fetch fake: records the calls and answers with what it was given. */
function fakeFetch(answer: Response | Error) {
  const calls: { url: string; init: RequestInit | undefined }[] = []
  const fn = (async (url: unknown, init?: RequestInit) => {
    calls.push({ url: String(url), init })
    if (answer instanceof Error) throw answer
    return answer
  }) as typeof fetch
  return { fn, calls }
}

const transport = (fn: typeof fetch, over: Partial<AiTransport> = {}): AiTransport => ({ baseUrl: 'http://ai.test', fetchFn: fn, ...over })

const failsWith = (code: string) => (err: unknown) => err instanceof AiFailure && err.code === code

// ─── generate ───────────────────────────────────────────────────────────────

test('generate posts the concept, the clientId and the token to /generate', async () => {
  const { fn, calls } = fakeFetch(respond(200, okBody))
  await generate(request, transport(fn))
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'http://ai.test/generate')
  assert.equal(calls[0].init?.method, 'POST')
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)), request)
})

test('a 200 with a usable brandbook resolves with it, quota included', async () => {
  const { fn } = fakeFetch(respond(200, okBody))
  const res = await generate(request, transport(fn))
  assert.ok('brandbook' in res)
  assert.deepEqual(res.brandbook, brandbook)
  assert.equal(res.remaining, 2)
  assert.equal(res.resetAt, '2026-11-11T00:00:00Z')
})

test('a 200 with fuera_de_tema resolves without a brandbook (D16)', async () => {
  const { fn } = fakeFetch(respond(200, { fuera_de_tema: true, ...metrics, remaining: 3, resetAt: null }))
  const res = await generate(request, transport(fn))
  assert.ok(!('brandbook' in res))
  assert.ok('fuera_de_tema' in res && res.fuera_de_tema === true)
})

test('quota_exceeded carries remaining and resetAt', async () => {
  const body = { error: { code: 'quota_exceeded', message: 'sin intentos' }, remaining: 0, resetAt: '2026-11-11T09:30:00Z' }
  const { fn } = fakeFetch(respond(429, body))
  await assert.rejects(generate(request, transport(fn)), (err: unknown) => {
    assert.ok(err instanceof AiFailure)
    assert.equal(err.code, 'quota_exceeded')
    assert.equal(err.remaining, 0)
    assert.equal(err.resetAt, '2026-11-11T09:30:00Z')
    return true
  })
})

test('global_limit arrives as its own code', async () => {
  const { fn } = fakeFetch(respond(429, { error: { code: 'global_limit', message: 'tope global' }, remaining: 1, resetAt: null }))
  await assert.rejects(generate(request, transport(fn)), failsWith('global_limit'))
})

test('an error without quota fields leaves remaining and resetAt as null', async () => {
  const { fn } = fakeFetch(respond(503, { error: { code: 'ai_unavailable', message: 'caída' } }))
  await assert.rejects(generate(request, transport(fn)), (err: unknown) => {
    assert.ok(err instanceof AiFailure)
    assert.equal(err.code, 'ai_unavailable')
    assert.equal(err.remaining, null)
    assert.equal(err.resetAt, null)
    return true
  })
})

test('an unknown error body falls back by status: 429 is quota, 502/503/504 are ai_unavailable, the rest bad_response', async () => {
  const { fn: f429 } = fakeFetch(respond(429, { whatever: true }))
  await assert.rejects(generate(request, transport(f429)), failsWith('quota_exceeded'))
  const { fn: f500 } = fakeFetch(respond(500, 'plain text'))
  await assert.rejects(generate(request, transport(f500)), failsWith('bad_response'))
  // revision de Gemini del paso 12 (P3): una caida del borde de Cloudflare (502/503/504) no es una respuesta rota del Worker
  const { fn: f503 } = fakeFetch(respond(503, undefined))
  await assert.rejects(generate(request, transport(f503)), failsWith('ai_unavailable'))
})

test('a connection error is network', async () => {
  const { fn } = fakeFetch(new TypeError('fetch failed'))
  await assert.rejects(generate(request, transport(fn)), failsWith('network'))
})

test('a 200 that is not JSON is bad_response', async () => {
  const { fn } = fakeFetch(respond(200, undefined))
  await assert.rejects(generate(request, transport(fn)), failsWith('bad_response'))
})

test('a brandbook with a pair_id outside the catalogue is bad_response', async () => {
  const { fn } = fakeFetch(respond(200, { ...okBody, brandbook: { ...brandbook, pair_id: 999_999 } }))
  await assert.rejects(generate(request, transport(fn)), failsWith('bad_response'))
})

test('a brandbook with a palette_id outside the catalogue is bad_response', async () => {
  const { fn } = fakeFetch(respond(200, { ...okBody, brandbook: { ...brandbook, palette_id: 'no-existe' } }))
  await assert.rejects(generate(request, transport(fn)), failsWith('bad_response'))
})

test('without a base URL nothing is fetched: not_configured', async () => {
  const { fn, calls } = fakeFetch(respond(200, okBody))
  await assert.rejects(generate(request, transport(fn, { baseUrl: null })), failsWith('not_configured'))
  assert.equal(calls.length, 0)
})

test('a request that outlives the client timeout is timeout', async () => {
  const hanging = ((_url: unknown, init?: RequestInit) =>
    new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))) as typeof fetch
  await assert.rejects(generate(request, transport(hanging, { timeoutMs: 20 })), failsWith('timeout'))
})

test('an abort by the caller rethrows the abort, not an AiFailure', async () => {
  const hanging = ((_url: unknown, init?: RequestInit) =>
    new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))) as typeof fetch
  const ac = new AbortController()
  const pending = generate(request, transport(hanging), ac.signal)
  ac.abort()
  await assert.rejects(pending, (err: unknown) => !(err instanceof AiFailure))
})

// ─── isUsableBrandbook ──────────────────────────────────────────────────────

test('isUsableBrandbook rejects empty phrase lists and strange moods', () => {
  assert.ok(isUsableBrandbook(brandbook))
  assert.ok(!isUsableBrandbook({ ...brandbook, concepts: [] }))
  assert.ok(!isUsableBrandbook({ ...brandbook, search_queries: ['ok', 42] }))
  assert.ok(!isUsableBrandbook({ ...brandbook, mood: 'festivo' }))
  assert.ok(!isUsableBrandbook({ ...brandbook, rationale: '  ' }))
})

// ─── getQuota ───────────────────────────────────────────────────────────────

test('getQuota asks with the clientId and takes a null resetAt', async () => {
  const { fn, calls } = fakeFetch(respond(200, { remaining: 3, resetAt: null }))
  const quota = await getQuota(request.clientId, transport(fn))
  assert.equal(calls[0].url, `http://ai.test/quota?clientId=${request.clientId}`)
  assert.deepEqual(quota, { remaining: 3, resetAt: null })
})

test('a quota answer without remaining is bad_response', async () => {
  const { fn } = fakeFetch(respond(200, { resetAt: null }))
  await assert.rejects(getQuota(request.clientId, transport(fn)), failsWith('bad_response'))
})

// ─── getClientId ────────────────────────────────────────────────────────────

class Memory implements KeyValue {
  data = new Map<string, string>()
  getItem(k: string) {
    return this.data.get(k) ?? null
  }
  setItem(k: string, v: string) {
    this.data.set(k, v)
  }
}

test('getClientId creates one UUID and keeps it in storage', () => {
  const storage = new Memory()
  const id = getClientId(storage)
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)
  assert.equal(storage.getItem(CLIENT_ID_KEY), id)
  assert.equal(getClientId(storage), id)
})

test('getClientId replaces a stored value that is not a UUID', () => {
  const storage = new Memory()
  storage.setItem(CLIENT_ID_KEY, 'no-soy-un-uuid')
  const id = getClientId(storage)
  assert.notEqual(id, 'no-soy-un-uuid')
  assert.equal(storage.getItem(CLIENT_ID_KEY), id)
})

test('without storage the id holds for the visit', () => {
  assert.equal(getClientId(null), getClientId(null))
})

// ─── generateLogo (W6 paso 12): POST /logo ──────────────────────────────────

// Las opciones son símbolos reales de L0 ya procesados (tests/fixtures/logo_armado_entrada.json), puestos en la
// respuesta de un fetch falso: ningún test llama a un modelo ni presenta esto como salida de uno.
const TOKEN = 'v1.1893456000000.FIRMA-SECRETA-DE-PRUEBA-0123456789'
const logoReq: LogoRequest = {
  clientId: '123e4567-e89b-42d3-a456-426614174000',
  turnstileToken: 'turnstile-de-prueba-777',
  logo: LOGO_BRIEF,
  logo_token: TOKEN,
}
const logoOk = { opciones: [opcionReal(0), opcionReal(1), opcionReal(2)], backend: 'modal', grillas: 1, remaining: 0, resetAt: '2026-12-01T09:00:00Z' }

test('generateLogo posts clientId, turnstile token, logo and logo_token to /logo, with no query string', async () => {
  const { fn, calls } = fakeFetch(respond(200, logoOk))
  await generateLogo(logoReq, transport(fn))
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'http://ai.test/logo')
  assert.equal(calls[0].init?.method, 'POST')
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)), logoReq)
})

test('a 200 with usable options resolves with them, the backend and the logo quota', async () => {
  const { fn } = fakeFetch(respond(200, logoOk))
  const res = await generateLogo(logoReq, transport(fn))
  assert.deepEqual(res.opciones, logoOk.opciones)
  assert.equal(res.backend, 'modal')
  assert.equal(res.grillas, 1)
  assert.equal(res.remaining, 0)
  assert.equal(res.resetAt, '2026-12-01T09:00:00Z')
})

test('logo errors arrive with their own code: token, captcha, quota, global cap, no image, no model', async () => {
  const cases: [number, string][] = [
    [403, 'logo_token_invalid'],
    [403, 'captcha_failed'],
    [429, 'quota_exceeded'],
    [429, 'global_limit'],
    [502, 'ai_invalid_output'],
    [503, 'ai_unavailable'],
    [400, 'invalid_params'],
  ]
  for (const [status, code] of cases) {
    const { fn } = fakeFetch(respond(status, { error: { code, message: 'x' }, remaining: 0, resetAt: '2026-12-01T09:00:00Z' }))
    await assert.rejects(generateLogo(logoReq, transport(fn)), failsWith(code), `${status} ${code}`)
  }
})

test('a logo quota error carries the logo remaining and resetAt', async () => {
  const body = { error: { code: 'quota_exceeded', message: 'x' }, remaining: 0, resetAt: '2026-12-01T09:00:00Z' }
  const { fn } = fakeFetch(respond(429, body))
  await assert.rejects(generateLogo(logoReq, transport(fn)), (err: unknown) => {
    assert.ok(err instanceof AiFailure)
    assert.equal(err.remaining, 0)
    assert.equal(err.resetAt, '2026-12-01T09:00:00Z')
    return true
  })
})

test('a connection error on /logo is network, and without a base URL nothing is fetched', async () => {
  const { fn } = fakeFetch(new TypeError('fetch failed'))
  await assert.rejects(generateLogo(logoReq, transport(fn)), failsWith('network'))
  const sin = fakeFetch(respond(200, logoOk))
  await assert.rejects(generateLogo(logoReq, transport(sin.fn, { baseUrl: null })), failsWith('not_configured'))
  assert.equal(sin.calls.length, 0)
})

test('the logo request waits 100 s before timeout, not the 36 s of /generate', async () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const hanging = ((_url: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))) as typeof fetch
    let outcome: unknown = 'pendiente'
    const pending = generateLogo(logoReq, transport(hanging)).then(
      () => (outcome = 'ok'),
      (err: unknown) => (outcome = err),
    )
    assert.equal(LOGO_CLIENT_TIMEOUT_MS, 100_000)
    mock.timers.tick(LOGO_CLIENT_TIMEOUT_MS - 1)
    await new Promise((resolve) => setImmediate(resolve)) // setImmediate no está simulado: deja correr toda la cadena de promesas
    assert.equal(outcome, 'pendiente', 'a los 99,999 s todavía espera')
    assert.ok(LOGO_CLIENT_TIMEOUT_MS - 1 > AI_CLIENT_TIMEOUT_MS, 'y eso es mucho más que los 36 s de /generate')
    mock.timers.tick(1)
    await pending
    assert.ok(failsWith('timeout')(outcome), 'a los 100 s, timeout')
  } finally {
    mock.timers.reset()
  }
})

test('LOGO_CLIENT_TIMEOUT_MS is longer than the Worker budget of /logo plus 5 s (read from wrangler.toml)', () => {
  const toml = readFileSync(new URL('../worker-ai/wrangler.toml', import.meta.url), 'utf8')
  const found = /^LOGO_TIMEOUT_BUDGET_MS\s*=\s*"(\d+)"/m.exec(toml)
  assert.ok(found, 'LOGO_TIMEOUT_BUDGET_MS tiene que estar en worker-ai/wrangler.toml (no se asume su valor)')
  const budget = Number(found[1])
  assert.ok(budget >= 1_000, `presupuesto leído: ${budget} ms`)
  assert.ok(LOGO_CLIENT_TIMEOUT_MS > budget + 5_000, `${LOGO_CLIENT_TIMEOUT_MS} ms tiene que ser mayor que ${budget} + 5.000 ms`)
})

test('a 200 the web cannot use is bad_response: no options, too many, a broken option, a missing quota', async () => {
  const mutate = (over: Record<string, unknown>) => ({ ...logoOk, ...over })
  const roto = (o: Record<string, unknown>) => ({ ...opcionReal(0), ...o })
  const chica16 = opcionReal(0).chica['16']
  const bad: [string, unknown][] = [
    ['sin opciones', mutate({ opciones: [] })],
    ['5 opciones', mutate({ opciones: [0, 1, 2, 3, 4].map((i) => opcionReal((i % 3) as 0 | 1 | 2, { dhash: String(i).repeat(16) })) })],
    ['opciones que no son una lista', mutate({ opciones: 'rayo' })],
    ['dhash roto', mutate({ opciones: [roto({ dhash: 'xyz' })] })],
    ['caso desconocido', mutate({ opciones: [roto({ caso: 'redondo' })] })],
    ['sin versión chica de 32', mutate({ opciones: [roto({ chica: { '16': chica16 } })] })],
    ['SVG que no es editable (tiene un <image>)', mutate({ opciones: [roto({ svg: opcionReal(0).svg.replace('<g ', '<image href="x"/><g ') })] })],
    ['SVG que no es negro', mutate({ opciones: [roto({ svg: opcionReal(0).svg.replace(/fill="#000000"/g, 'fill="#ff0000"') })] })],
    [
      'SVG chico con otro trazo',
      mutate({ opciones: [roto({ chica: { ...opcionReal(0).chica, '16': { ...chica16, svg: chica16.svg.replace('stroke="#000000"', 'stroke="#123456"') } } })] }),
    ],
    ['backend desconocido', mutate({ backend: 'gpu-de-un-amigo' })],
    ['grillas desconocidas', mutate({ grillas: 3 })],
    ['sin remaining', mutate({ remaining: undefined })],
  ]
  for (const [que, body] of bad) {
    const { fn } = fakeFetch(respond(200, body))
    await assert.rejects(generateLogo(logoReq, transport(fn)), failsWith('bad_response'), que)
  }
})

test('the node cap follows the logo: simple + clean 330, simple + rough 1,000, detailed none', () => {
  assert.equal(topeNodosDe({ detail: 'simple', texture: 'clean' }), 330)
  assert.equal(topeNodosDe({ detail: 'simple', texture: 'rough' }), 1_000)
  assert.equal(topeNodosDe({ detail: 'detailed', texture: 'clean' }), null)
  assert.equal(topeNodosDe({ detail: 'detailed', texture: 'rough' }), null)
})

test('an option over the node cap of its logo is bad_response', async () => {
  // la opción real de 269 nodos pasa con el tope de simple + clean (330) y no con un logo que pida menos nodos de los que trae
  const { fn: ok } = fakeFetch(respond(200, { ...logoOk, opciones: [opcionReal(2)] }))
  await generateLogo(logoReq, transport(ok))
  // el mismo SVG con 1 nodo de más que el tope no se puede fabricar sin escribir un SVG a mano: se prueba con el tope real
  // sobre un SVG que repite el path hasta pasar de 330 nodos (misma estructura, ids correlativos)
  const s = opcionReal(0).svg
  const path = /<path id="ah-simbolo-01"[^>]*\/>/.exec(s)![0]
  const extra = Array.from({ length: 3 }, (_, i) => path.replace('ah-simbolo-01', `ah-simbolo-0${i + 2}`)).join('\n    ')
  const pesado = s.replace(path, `${path}\n    ${extra}`)
  const { fn } = fakeFetch(respond(200, { ...logoOk, opciones: [opcionReal(0, { svg: pesado })] }))
  await assert.rejects(generateLogo(logoReq, transport(fn)), failsWith('bad_response'), '4 copias de 182 nodos pasan de 330')
  // con detail detailed no hay tope
  const detailed = { ...logoReq, logo: { ...LOGO_BRIEF, detail: 'detailed' as const } }
  const { fn: libre } = fakeFetch(respond(200, { ...logoOk, opciones: [opcionReal(0, { svg: pesado })] }))
  await generateLogo(detailed, transport(libre))
})

test('tokenVenceEn reads the expiry of a logo_token without verifying it', () => {
  assert.equal(tokenVenceEn('v1.1893456000000.abc'), 1_893_456_000_000)
  assert.equal(tokenVenceEn(TOKEN), 1_893_456_000_000)
  for (const malo of ['', 'v1', 'v2.1893456000000.abc', 'v1.mañana.abc', 'v1.-5.abc', 'v1..abc', 'v1.1893456000000', 'x']) {
    assert.equal(tokenVenceEn(malo), null, JSON.stringify(malo))
  }
})

test('the logo_token never appears in a URL or in any console output, in success or in any failure', async () => {
  const salidas: string[] = []
  for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    mock.method(console, m, (...args: unknown[]) => void salidas.push(args.map((a) => (a instanceof Error ? `${a.message} ${a.stack}` : JSON.stringify(a))).join(' ')))
  }
  try {
    const respuestas: (Response | Error)[] = [
      respond(200, logoOk),
      respond(403, { error: { code: 'logo_token_invalid', message: 'x' } }),
      respond(429, { error: { code: 'quota_exceeded', message: 'x' }, remaining: 0, resetAt: null }),
      respond(502, { error: { code: 'ai_invalid_output', message: 'x' } }),
      respond(200, { ...logoOk, opciones: [] }),
      respond(200, undefined),
      new TypeError(`fetch failed ${logoReq.turnstileToken}`),
    ]
    const urls: string[] = []
    let cuerpos = 0
    for (const r of respuestas) {
      const { fn, calls } = fakeFetch(r)
      await generateLogo(logoReq, transport(fn)).catch(() => undefined)
      for (const c of calls) {
        urls.push(c.url)
        if (String(c.init?.body).includes(TOKEN)) cuerpos++
      }
    }
    assert.equal(urls.length, respuestas.length)
    assert.equal(cuerpos, respuestas.length, 'el token sí va en el cuerpo de cada pedido (si no, este test pasaría por construcción)')
    for (const url of urls) {
      assert.ok(!url.includes(TOKEN) && !url.includes('FIRMA-SECRETA') && !url.includes(logoReq.turnstileToken), `URL: ${url}`)
      assert.equal(new URL(url).search, '', 'sin query string')
    }
    const todo = salidas.join('\n')
    assert.ok(!todo.includes('FIRMA-SECRETA') && !todo.includes(logoReq.turnstileToken), 'nada en console.*')
  } finally {
    mock.restoreAll()
  }
})

// ─── generateLogoNombre (W6, paso 12c) ──────────────────────────────────────

const nombreReq: LogoNombreRequest = { ...logoReq, par_titular: 2, par_texto: 33 }
const nombreOk = { ...contornosReales(), remaining: 4, resetAt: '2026-12-01T09:00:00Z' }

test('generateLogoNombre posts clientId, turnstile token, logo, logo_token and the two pairs to /logo-nombre, with no query string', async () => {
  const { fn, calls } = fakeFetch(respond(200, nombreOk))
  await generateLogoNombre(nombreReq, transport(fn))
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'http://ai.test/logo-nombre')
  assert.equal(calls[0].init?.method, 'POST')
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)), nombreReq)
})

test('a 200 with the 4 contours resolves with them and the quota of /logo-nombre', async () => {
  const { fn } = fakeFetch(respond(200, nombreOk))
  const res = await generateLogoNombre(nombreReq, transport(fn))
  assert.deepEqual(res.nombre, nombreOk.nombre)
  assert.deepEqual(res.tagline, nombreOk.tagline)
  assert.deepEqual(res.sello_nombre, nombreOk.sello_nombre)
  assert.deepEqual(res.sello, nombreOk.sello)
  assert.equal(res.sello_nombre.tratamiento, 'mayusculas-amplio', 'el sello va siempre en mayúsculas con espaciado amplio')
  assert.equal(res.tagline.tratamiento, null, 'el tagline va "como viene"')
  assert.equal(res.remaining, 4)
  assert.equal(res.resetAt, '2026-12-01T09:00:00Z')
})

test('/logo-nombre errors arrive with their own code and quota: token, captcha, quota, global cap, text without glyph, no Modal', async () => {
  const casos: [number, string, Record<string, unknown>][] = [
    [403, 'logo_token_invalid', {}],
    [403, 'captcha_failed', { remaining: 3, resetAt: null }],
    [429, 'quota_exceeded', { remaining: 0, resetAt: '2026-12-01T09:00:00Z' }],
    [429, 'global_limit', { remaining: 0, resetAt: null }],
    [400, 'invalid_params', {}],
    [502, 'ai_invalid_output', { remaining: 5, resetAt: null }],
    [503, 'ai_unavailable', { remaining: 5, resetAt: null }],
    [500, 'missing_config', {}],
  ]
  for (const [status, code, quota] of casos) {
    const { fn } = fakeFetch(respond(status, { error: { code, message: 'x' }, ...quota }))
    await assert.rejects(generateLogoNombre(nombreReq, transport(fn)), (err: unknown) => {
      assert.ok(failsWith(code)(err), `${status} ${code}`)
      assert.equal((err as AiFailure).remaining, 'remaining' in quota ? quota.remaining : null)
      assert.equal((err as AiFailure).resetAt, 'resetAt' in quota ? quota.resetAt : null)
      return true
    })
  }
})

test('a connection error on /logo-nombre is network, and without a base URL nothing is fetched', async () => {
  await assert.rejects(generateLogoNombre(nombreReq, transport(fakeFetch(new TypeError('fetch failed')).fn)), failsWith('network'))
  const { fn, calls } = fakeFetch(respond(200, nombreOk))
  await assert.rejects(generateLogoNombre(nombreReq, transport(fn, { baseUrl: null })), failsWith('not_configured'))
  assert.equal(calls.length, 0)
})

test('the /logo-nombre request has its own timeout, NOMBRE_CLIENT_TIMEOUT_MS: not the 36 s of /generate nor the 100 s of /logo', async () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const hanging = ((_url: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))) as typeof fetch
    let outcome: unknown = 'pendiente'
    const pending = generateLogoNombre(nombreReq, transport(hanging)).then(
      () => (outcome = 'ok'),
      (err: unknown) => (outcome = err),
    )
    assert.equal(NOMBRE_CLIENT_TIMEOUT_MS, 20_000)
    mock.timers.tick(NOMBRE_CLIENT_TIMEOUT_MS - 1)
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(outcome, 'pendiente', 'a los 19,999 s todavía espera')
    mock.timers.tick(1)
    await pending
    assert.ok(failsWith('timeout')(outcome), 'a los 20 s, timeout')
  } finally {
    mock.timers.reset()
  }
})

test('NOMBRE_CLIENT_TIMEOUT_MS is the Worker budget of /logo-nombre plus 5 s (read from wrangler.toml)', () => {
  const toml = readFileSync(new URL('../worker-ai/wrangler.toml', import.meta.url), 'utf8')
  const found = /^NOMBRE_TIMEOUT_BUDGET_MS\s*=\s*"(\d+)"/m.exec(toml)
  assert.ok(found, 'NOMBRE_TIMEOUT_BUDGET_MS tiene que estar en worker-ai/wrangler.toml (no se asume su valor)')
  const budget = Number(found[1])
  assert.ok(budget >= 1_000, `presupuesto leído: ${budget} ms`)
  assert.equal(NOMBRE_CLIENT_TIMEOUT_MS, budget + 5_000)
})

test('a 200 the web cannot use is bad_response: a contour missing, empty, with another unit, without ink, a role without tagline, a missing quota', async () => {
  const bueno = contornosReales()
  const sinNombre: Record<string, unknown> = { ...nombreOk }
  delete sinNombre.nombre
  const malos: unknown[] = [
    sinNombre,
    { ...nombreOk, tagline: null },
    { ...nombreOk, sello: { ...bueno.sello, glifos: [] } },
    { ...nombreOk, sello_nombre: null },
    { ...nombreOk, sello_nombre: { ...bueno.sello_nombre, glifos: [] } },
    // Nacho (30/11): el sello va SIEMPRE en mayúsculas con espaciado amplio; la web no lo toma con otro tratamiento
    { ...nombreOk, sello: { ...bueno.sello, tratamiento: 'minusculas-normal' } },
    { ...nombreOk, sello_nombre: { ...bueno.sello_nombre, tratamiento: 'mayusculas-ajustado' } },
    { ...nombreOk, sello: { ...bueno.sello, tratamiento: null } },
    { ...nombreOk, nombre: { ...bueno.nombre, unidades_em: 2048 } },
    { ...nombreOk, nombre: { ...bueno.nombre, fill_rule: 'evenodd' } },
    { ...nombreOk, nombre: { ...bueno.nombre, glifos: bueno.nombre.glifos.map((g) => ({ ...g, d: null })) } },
    { ...nombreOk, nombre: { ...bueno.nombre, tratamiento: 'amplio' } },
    { ...nombreOk, tagline: { ...bueno.tagline, metricas: { alto_mayuscula: 0, avance: 100 } } },
    { ...nombreOk, tagline: { ...bueno.tagline, metricas: { alto_mayuscula: 700, avance: -1 } } },
    { ...nombreOk, tagline: { ...bueno.tagline, glifos: [{ texto: 'a', x: 'cero', avance: 1, d: 'M0 0Z' }] } },
    { ...nombreOk, remaining: undefined },
    { ...nombreOk, resetAt: 5 },
    [],
    'no soy un objeto',
  ]
  for (const malo of malos) {
    const { fn } = fakeFetch(respond(200, malo))
    await assert.rejects(generateLogoNombre(nombreReq, transport(fn)), failsWith('bad_response'), JSON.stringify(malo).slice(0, 120))
  }
  await assert.rejects(generateLogoNombre(nombreReq, transport(fakeFetch(respond(200, undefined)).fn)), failsWith('bad_response'))
})

test('the logo_token never appears in a URL or in any console output of /logo-nombre, in success or in any failure', async () => {
  const salidas: string[] = []
  for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    mock.method(console, m, (...args: unknown[]) => void salidas.push(args.map((a) => (a instanceof Error ? `${a.message} ${a.stack}` : JSON.stringify(a))).join(' ')))
  }
  try {
    const respuestas: (Response | Error)[] = [
      respond(200, nombreOk),
      respond(403, { error: { code: 'logo_token_invalid', message: 'x' } }),
      respond(429, { error: { code: 'quota_exceeded', message: 'x' }, remaining: 0, resetAt: null }),
      respond(502, { error: { code: 'ai_invalid_output', message: 'x' } }),
      respond(200, { ...nombreOk, nombre: null }),
      respond(200, undefined),
      new TypeError(`fetch failed ${nombreReq.turnstileToken}`),
    ]
    const urls: string[] = []
    let cuerpos = 0
    for (const r of respuestas) {
      const { fn, calls } = fakeFetch(r)
      await generateLogoNombre(nombreReq, transport(fn)).catch(() => undefined)
      for (const c of calls) {
        urls.push(c.url)
        if (String(c.init?.body).includes(TOKEN)) cuerpos++
      }
    }
    assert.equal(urls.length, respuestas.length)
    assert.equal(cuerpos, respuestas.length, 'el token sí va en el cuerpo de cada pedido (si no, este test pasaría por construcción)')
    for (const url of urls) {
      assert.ok(!url.includes(TOKEN) && !url.includes('FIRMA-SECRETA') && !url.includes(nombreReq.turnstileToken), `URL: ${url}`)
      assert.equal(new URL(url).search, '', 'sin query string')
    }
    const todo = salidas.join('\n')
    assert.ok(!todo.includes('FIRMA-SECRETA') && !todo.includes(nombreReq.turnstileToken), 'nada en console.*')
  } finally {
    mock.restoreAll()
  }
})

// ─── Revisión de Gemini del paso 12 (P3) y el texto de Nacho del logo vencido ───────────────────────

test('P3: a /logo answer whose remaining is not a count of attempts (negative, decimal, NaN, infinite, text) is bad_response', async () => {
  for (const remaining of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '3']) {
    const { fn } = fakeFetch(respond(200, { ...logoOk, remaining }))
    await assert.rejects(generateLogo(logoReq, transport(fn)), failsWith('bad_response'), String(remaining))
  }
  const { fn } = fakeFetch(respond(200, { ...logoOk, remaining: 7 }))
  assert.equal((await generateLogo(logoReq, transport(fn))).remaining, 7)
})

test('P3: the same for the remaining of /logo-nombre', async () => {
  for (const remaining of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '3']) {
    const { fn } = fakeFetch(respond(200, { ...nombreOk, remaining }))
    await assert.rejects(generateLogoNombre(nombreReq, transport(fn)), failsWith('bad_response'), String(remaining))
  }
  const { fn } = fakeFetch(respond(200, { ...nombreOk, remaining: 0 }))
  assert.equal((await generateLogoNombre(nombreReq, transport(fn))).remaining, 0)
})

test('P3: options with the same fingerprint are bad_response (the page keys them by it)', async () => {
  const { fn } = fakeFetch(respond(200, { ...logoOk, opciones: [opcionReal(0), opcionReal(1), opcionReal(0)] }))
  await assert.rejects(generateLogo(logoReq, transport(fn)), failsWith('bad_response'))
  const distintas = fakeFetch(respond(200, logoOk))
  assert.equal((await generateLogo(logoReq, transport(distintas.fn))).opciones.length, 3)
})

test('P3: an option whose texture is not the one the logo asked for is bad_response', async () => {
  const rough = (i: 0 | 1 | 2) => opcionReal(i, { textura: 'rough' })
  const { fn } = fakeFetch(respond(200, { ...logoOk, opciones: [opcionReal(0), rough(1)] }))
  await assert.rejects(generateLogo(logoReq, transport(fn)), failsWith('bad_response'), 'pidio clean y llega una rough')
  const roughReq = { ...logoReq, logo: { ...LOGO_BRIEF, texture: 'rough' as const } }
  const otra = fakeFetch(respond(200, { ...logoOk, opciones: [opcionReal(0)] }))
  await assert.rejects(generateLogo(roughReq, transport(otra.fn)), failsWith('bad_response'), 'pidio rough y llega una clean')
  const buena = fakeFetch(respond(200, { ...logoOk, opciones: [rough(0), rough(1)] }))
  assert.equal((await generateLogo(roughReq, transport(buena.fn))).opciones.length, 2)
})

test('P3: 502, 503 and 504 without an error body the web knows are ai_unavailable in every endpoint; 500 and 403 stay bad_response', async () => {
  const llamadas: [string, (t: AiTransport) => Promise<unknown>][] = [
    ['generate', (t) => generate(request, t)],
    ['generateLogo', (t) => generateLogo(logoReq, t)],
    ['generateLogoNombre', (t) => generateLogoNombre(nombreReq, t)],
    ['getQuota', (t) => getQuota(request.clientId, t)],
  ]
  const cuerpos: [string, unknown][] = [
    ['no es JSON', undefined],
    ['JSON sin error', { whatever: true }],
    ['codigo que no conocemos', { error: { code: 'rayo', message: 'x' } }],
  ]
  for (const [nombre, llamar] of llamadas) {
    for (const [que, cuerpo] of cuerpos) {
      for (const status of [502, 503, 504]) {
        const { fn } = fakeFetch(respond(status, cuerpo))
        await assert.rejects(llamar(transport(fn)), failsWith('ai_unavailable'), `${nombre} ${status} (${que})`)
      }
      for (const status of [403, 500]) {
        const { fn } = fakeFetch(respond(status, cuerpo))
        await assert.rejects(llamar(transport(fn)), failsWith('bad_response'), `${nombre} ${status} (${que})`)
      }
    }
  }
})

// El texto de Nacho (30/11) para el logo vencido: una sola vez, para el 403 de /logo y el de /logo-nombre.
const TEXTO_LOGO_VENCIDO =
  'Se venció el tiempo para pedir el logo de esta propuesta. Generá la propuesta de nuevo para pedirlo (usa uno de tus intentos). No se descontó tu logo del día.'

test('the expired-logo text of Nacho is what the visitor reads for a 403 logo_token_invalid, on /logo and on /logo-nombre', async () => {
  assert.equal(new AiFailure('logo_token_invalid').message, TEXTO_LOGO_VENCIDO)
  const quien = (err: unknown) => err instanceof AiFailure && err.code === 'logo_token_invalid' && err.message === TEXTO_LOGO_VENCIDO
  const { fn } = fakeFetch(respond(403, { error: { code: 'logo_token_invalid', message: 'texto del Worker, que la web no muestra' } }))
  await assert.rejects(generateLogo(logoReq, transport(fn)), quien)
  await assert.rejects(generateLogoNombre(nombreReq, transport(fn)), quien)
  assert.notEqual(new AiFailure('captcha_failed').message, TEXTO_LOGO_VENCIDO, 'solo el logo vencido lleva este texto')
})
