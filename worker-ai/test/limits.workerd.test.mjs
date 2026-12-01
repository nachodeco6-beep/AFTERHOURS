// Simultaneity on the real thing: the built Worker and the Durable Object with SQLite, running in
// workerd through Miniflare. In Node these tests would prove little, because the ledger is synchronous.
// Gemini and siteverify are SIMULATED with outboundService: BOOK is written by hand and is not the
// output of a model. For /logo (W6, step 9), Workers AI is SIMULATED by a second worker that answers `run` by RPC
// as the `AI` binding, and Modal /procesar by outboundService (test/support/modal.mjs): no image is real.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, before, beforeEach, test } from 'node:test'
import { convertV4MiniflareOptions, Miniflare } from 'miniflare'
import { firmarLogo } from '../src/logo-token.ts'
import { LOGO } from './support/logo.mjs'
import { DH, entregable, GENERAR_URL, MODAL_KEY, MODAL_SECRET, nombreModal, NOMBRE_URL, procesado, PROCESAR_URL } from './support/modal.mjs'

const ORIGIN = 'http://localhost:5173'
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

const script = readFileSync(new URL('../dist/worker.js', import.meta.url), 'utf8')
let geminiCalls = 0
let geminiDelayMs = 100
let nextClient = 0

/** A browser nobody used yet, so the tests share one object without stepping on each other. */
const newClient = () => `${String(++nextClient).padStart(8, '0')}-1111-4111-8111-111111111111`
/** A network nobody used yet. */
const newIp = () => `198.51.${Math.floor(nextClient / 250)}.${(nextClient % 250) + 1}`

async function outbound(request) {
  const url = new URL(request.url)
  if (url.hostname === 'challenges.cloudflare.com') return Response.json({ success: true })
  if (url.hostname === 'generativelanguage.googleapis.com') {
    geminiCalls++
    await new Promise((resolve) => setTimeout(resolve, geminiDelayMs))
    return Response.json({
      candidates: [{ content: { parts: [{ text: JSON.stringify(BOOK) }] } }],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, thoughtsTokenCount: 1 },
    })
  }
  throw new Error(`salida no esperada a ${url.hostname}`)
}

function start(bindings) {
  return new Miniflare(
    convertV4MiniflareOptions({
      workers: [
        {
          name: 'afterhours-ai',
          modules: true,
          script,
          compatibilityDate: '2025-10-01',
          durableObjects: { LIMITS: { className: 'LimitsDO', useSQLite: true } },
          outboundService: outbound,
          bindings: {
            GEMINI_API_KEY: 'gemini-key-no-real',
            GEMINI_MODEL: 'model-main',
            ALLOWED_ORIGINS: ORIGIN,
            AI_TIMEOUT_BUDGET_MS: '3000',
            AI_ATTEMPT_TIMEOUT_MS: '2000',
            AI_MIN_ATTEMPT_MS: '5',
            AI_BACKOFF_BASE_MS: '1',
            AI_MAX_OUTPUT_TOKENS: '4096',
            QUOTA_HOLD_MS: '10000',
            TURNSTILE_SECRET_KEY: 'turnstile-secret-no-real',
            IP_HASH_SECRET: 'ip-secret-no-real',
            LOGO_SIGNING_SECRET: 'logo-signing-secret-no-real',
            LOGO_TOKEN_TTL_MS: '604800000',
            ...bindings,
          },
        },
      ],
    }),
  )
}

const generate = (mf, clientId, ip) =>
  mf.dispatchFetch('http://w.example/generate', {
    method: 'POST',
    headers: { Origin: ORIGIN, 'CF-Connecting-IP': ip },
    body: JSON.stringify({ concept: 'Una cafetería junto al mar', clientId, turnstileToken: 'token-simulado' }),
  })

// Each body is read as soon as its response arrives. Waiting for the whole burst loses bodies: a rejection arrives
// about 100 ms before a generation, and a garbage collection in between leaves it empty ("Body has already been
// read"). Miniflare asks for this too: see MINIFLARE_ASSERT_BODIES_CONSUMED in dispatchFetch.
const readAll = (pending) =>
  Promise.all(pending.map(async (response) => {
    const res = await response
    return { status: res.status, body: await res.json() }
  }))

let tight, wide

before(async () => {
  tight = start({ FREE_PER_24H: '1', IP_PER_DAY: '1000', GLOBAL_PER_DAY: '100000' })
  wide = start({ FREE_PER_24H: '3', IP_PER_DAY: '1000', GLOBAL_PER_DAY: '100000' })
  await Promise.all([tight.ready, wide.ready])
})

after(async () => {
  await Promise.all([tight.dispose(), wide.dispose()])
})

beforeEach(() => {
  geminiCalls = 0
  geminiDelayMs = 100
})

test('DoD, on the real object: two simultaneous requests with 1 attempt left, only one passes', async () => {
  const client = newClient()
  const ip = newIp()
  const results = await readAll([generate(tight, client, ip), generate(tight, client, ip)])

  assert.deepEqual(results.map((r) => r.status).sort(), [200, 429], JSON.stringify(results))
  assert.equal(geminiCalls, 1, 'el segundo se rechaza sin llamar a Gemini')
  assert.equal(results.find((r) => r.status === 429).body.error.code, 'quota_exceeded')
  assert.equal(results.find((r) => r.status === 200).body.remaining, 0)
})

test('a burst of 12 simultaneous requests with 3 attempts: exactly 3 pass', async () => {
  const client = newClient()
  const ip = newIp()
  const burst = Array.from({ length: 12 }, () => generate(wide, client, ip))
  const results = await readAll(burst)

  assert.equal(results.filter((r) => r.status === 200).length, 3, JSON.stringify(results.map((r) => r.status)))
  assert.equal(results.filter((r) => r.status === 429).length, 9)
  assert.equal(geminiCalls, 3)
})

test('the IP cap holds under a burst of different browsers', async () => {
  const mf = start({ FREE_PER_24H: '3', IP_PER_DAY: '2', GLOBAL_PER_DAY: '100000' })
  try {
    const ip = newIp()
    const burst = Array.from({ length: 6 }, () => generate(mf, newClient(), ip))
    const results = await readAll(burst)
    assert.equal(results.filter((r) => r.status === 200).length, 2, JSON.stringify(results.map((r) => r.status)))
    assert.equal(geminiCalls, 2)
  } finally {
    await mf.dispose()
  }
})

test('the global cap holds under a burst: holds in progress count, so it never goes over', async () => {
  const mf = start({ FREE_PER_24H: '3', IP_PER_DAY: '1000', GLOBAL_PER_DAY: '12' })
  try {
    const burst = Array.from({ length: 6 }, () => generate(mf, newClient(), newIp()))
    const results = await readAll(burst)
    assert.equal(results.filter((r) => r.status === 200).length, 2, JSON.stringify(results.map((r) => r.status)))
    assert.equal(results.filter((r) => r.status === 429 && r.body.error.code === 'global_limit').length, 4)
    assert.equal(geminiCalls, 2)

    // Each one used 1 call and gave 5 back, so it opens again without waiting for the next day.
    const later = await generate(mf, newClient(), newIp())
    assert.equal(later.status, 200)
    await later.json()
  } finally {
    await mf.dispose()
  }
})

test('the count survives between requests and /quota reads the same object', async () => {
  const client = newClient()
  const ip = newIp()
  await (await generate(wide, client, ip)).json()
  const res = await wide.dispatchFetch(`http://w.example/quota?clientId=${client}`, {
    headers: { Origin: ORIGIN, 'CF-Connecting-IP': ip },
  })
  assert.equal(res.status, 200)
  const quota = await res.json()
  assert.equal(quota.remaining, 2)
  assert.equal(Date.parse(quota.resetAt) > Date.now() + 23 * 60 * 60 * 1000, true, quota.resetAt)
})

// ─── W6, step 9: the logo counter on the real object ───────────────────────

const LOGO_SECRET = 'logo-signing-secret-no-real'
let procesarCalls = 0
let procesarImages = []
let unexpected = []

// Workers AI, simulated: a worker of its own whose `run` the main Worker calls by RPC, as it calls the real binding.
const FAKE_AI = `
import { WorkerEntrypoint } from 'cloudflare:workers'
export class FakeAi extends WorkerEntrypoint {
  async run(model, inputs, options) {
    // The Worker must pass the signal, as it does to the real binding: without it this fails and the logo goes to Modal.
    if (!(options?.signal instanceof AbortSignal)) throw new Error('5006: sin signal')
    await new Promise((resolve) => setTimeout(resolve, 100))
    return { image: '/9j/grilla-simulada-en-workerd' }
  }
}
export default { fetch: () => new Response('fake-ai') }
`

async function logoOutbound(request) {
  const url = new URL(request.url)
  if (url.hostname === 'challenges.cloudflare.com') return Response.json({ success: true })
  // Inside workerd the URL arrives normalized, with the "/" of the root path.
  if (request.url === new URL(PROCESAR_URL).href) {
    procesarCalls++
    procesarImages.push((await request.json()).imagen)
    return Response.json(procesado([entregable(1, DH[0]), entregable(2, DH[1]), entregable(3, DH[2])]))
  }
  unexpected.push(url.hostname)
  throw new Error(`salida no esperada a ${url.hostname}`)
}

function startLogo(bindings) {
  return new Miniflare(
    convertV4MiniflareOptions({
      workers: [
        {
          name: 'afterhours-ai',
          modules: true,
          script,
          compatibilityDate: '2025-10-01',
          // The real binding takes `{ signal }` (AiOptions.signal); a simulated one over RPC only gets it with this flag.
          compatibilityFlags: ['enable_abortsignal_rpc'],
          durableObjects: { LIMITS: { className: 'LimitsDO', useSQLite: true } },
          serviceBindings: { AI: { name: 'fake-ai', entrypoint: 'FakeAi' } },
          outboundService: logoOutbound,
          bindings: {
            GEMINI_API_KEY: 'gemini-key-no-real',
            GEMINI_MODEL: 'model-main',
            ALLOWED_ORIGINS: ORIGIN,
            AI_TIMEOUT_BUDGET_MS: '3000',
            AI_ATTEMPT_TIMEOUT_MS: '2000',
            AI_MIN_ATTEMPT_MS: '5',
            AI_BACKOFF_BASE_MS: '1',
            AI_MAX_OUTPUT_TOKENS: '4096',
            FREE_PER_24H: '3',
            IP_PER_DAY: '1000',
            GLOBAL_PER_DAY: '100000',
            QUOTA_HOLD_MS: '10000',
            TURNSTILE_SECRET_KEY: 'turnstile-secret-no-real',
            IP_HASH_SECRET: 'ip-secret-no-real',
            LOGO_SIGNING_SECRET: LOGO_SECRET,
            LOGO_TOKEN_TTL_MS: '604800000',
            LOGO_MODELO_SIMPLE: '@cf/black-forest-labs/flux-1-schnell',
            LOGO_MODELO_DETALLADO: '@cf/black-forest-labs/flux-1-schnell',
            LOGO_WAI_TIMEOUT_MS: '2000',
            MODAL_GENERAR_URL: GENERAR_URL,
            MODAL_PROCESAR_URL: PROCESAR_URL,
            MODAL_KEY,
            MODAL_SECRET,
            LOGO_MODELO_MODAL: 'black-forest-labs/FLUX.1-schnell',
            LOGO_MIN_OPCIONES: '3',
            LOGO_MIN_SEGUNDA_MS: '100',
            LOGO_TIMEOUT_BUDGET_MS: '5000',
            LOGO_PER_24H: '1',
            LOGO_IP_PER_DAY: '1000',
            LOGO_GLOBAL_PER_DAY: '100000',
            LOGO_HOLD_MS: '15000',
            ...bindings,
          },
        },
        { name: 'fake-ai', modules: true, script: FAKE_AI, compatibilityDate: '2025-10-01', compatibilityFlags: ['enable_abortsignal_rpc'] },
      ],
    }),
  )
}

const askLogo = async (mf, clientId, ip) =>
  mf.dispatchFetch('http://w.example/logo', {
    method: 'POST',
    headers: { Origin: ORIGIN, 'CF-Connecting-IP': ip },
    body: JSON.stringify({ clientId, turnstileToken: 'token-simulado', logo: LOGO, logo_token: await firmarLogo(LOGO, LOGO_SECRET, Date.now(), 604800000) }),
  })

test('logo counter on the real object: the second logo of the day is a 429, and of two at once only one passes', async () => {
  const mf = startLogo({})
  try {
    await mf.ready
    procesarCalls = 0
    procesarImages = []
    unexpected = []
    const client = newClient()
    const ip = newIp()
    const first = await askLogo(mf, client, ip)
    const firstBody = await first.json()
    assert.equal(first.status, 200, JSON.stringify(firstBody))
    assert.equal(firstBody.opciones.length, 3)
    assert.equal(firstBody.remaining, 0)
    const second = await askLogo(mf, client, ip)
    assert.equal(second.status, 429)
    assert.equal((await second.json()).error.code, 'quota_exceeded')
    assert.equal(procesarCalls, 1, 'el segundo se rechaza sin pedir imagen')
    assert.deepEqual(procesarImages, ['/9j/grilla-simulada-en-workerd'], 'la imagen salió del Workers AI simulado por RPC')
    assert.deepEqual(unexpected, [], 'ni Modal /generar ni otra salida')

    procesarCalls = 0
    const other = newClient()
    const results = await readAll([askLogo(mf, other, ip), askLogo(mf, other, ip)])
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 429], JSON.stringify(results))
    assert.equal(procesarCalls, 1)

    // The text attempts of that browser are untouched.
    const quota = await mf.dispatchFetch(`http://w.example/quota?clientId=${client}`, { headers: { Origin: ORIGIN, 'CF-Connecting-IP': ip } })
    assert.deepEqual(await quota.json(), { remaining: 3, resetAt: null })
  } finally {
    await mf.dispose()
  }
})

// ─── W6, step 12c: the nombre counter on the real object ───────────────────

let nombreCalls = 0
let nombreUnexpected = []

// /nombre of Modal, simulated by outboundService (test/support/modal.mjs): no font is real.
async function nombreOutbound(request) {
  const url = new URL(request.url)
  if (url.hostname === 'challenges.cloudflare.com') return Response.json({ success: true })
  if (request.url === new URL(NOMBRE_URL).href) {
    nombreCalls++
    const body = await request.json()
    await new Promise((resolve) => setTimeout(resolve, 100))
    return Response.json(nombreModal(body.rol, body.texto, body.tratamiento ?? null))
  }
  nombreUnexpected.push(url.hostname)
  throw new Error(`salida no esperada a ${url.hostname}`)
}

function startNombre(bindings) {
  return new Miniflare(
    convertV4MiniflareOptions({
      workers: [
        {
          name: 'afterhours-ai',
          modules: true,
          script,
          compatibilityDate: '2025-10-01',
          durableObjects: { LIMITS: { className: 'LimitsDO', useSQLite: true } },
          outboundService: nombreOutbound,
          bindings: {
            ALLOWED_ORIGINS: ORIGIN,
            TURNSTILE_SECRET_KEY: 'turnstile-secret-no-real',
            IP_HASH_SECRET: 'ip-secret-no-real',
            LOGO_SIGNING_SECRET: LOGO_SECRET,
            LOGO_TOKEN_TTL_MS: '604800000',
            // For the /quota of the text ledger, to see that it is untouched.
            AI_TIMEOUT_BUDGET_MS: '3000',
            FREE_PER_24H: '3',
            IP_PER_DAY: '1000',
            GLOBAL_PER_DAY: '100000',
            QUOTA_HOLD_MS: '10000',
            MODAL_NOMBRE_URL: NOMBRE_URL,
            MODAL_KEY,
            MODAL_SECRET,
            NOMBRE_TIMEOUT_BUDGET_MS: '3000',
            NOMBRE_PER_24H: '1',
            NOMBRE_IP_PER_DAY: '1000',
            NOMBRE_GLOBAL_PER_DAY: '100000',
            NOMBRE_HOLD_MS: '8000',
            ...bindings,
          },
        },
      ],
    }),
  )
}

const askNombre = async (mf, clientId, ip) =>
  mf.dispatchFetch('http://w.example/logo-nombre', {
    method: 'POST',
    headers: { Origin: ORIGIN, 'CF-Connecting-IP': ip },
    body: JSON.stringify({
      clientId,
      turnstileToken: 'token-simulado',
      logo: LOGO,
      logo_token: await firmarLogo(LOGO, LOGO_SECRET, Date.now(), 604800000),
      par_titular: 2,
      par_texto: 33,
    }),
  })

test('nombre counter on the real object: the second request of the day is a 429, and of two at once only one passes', async () => {
  const mf = startNombre({})
  try {
    await mf.ready
    nombreCalls = 0
    nombreUnexpected = []
    const client = newClient()
    const ip = newIp()
    const first = await askNombre(mf, client, ip)
    const firstBody = await first.json()
    assert.equal(first.status, 200, JSON.stringify(firstBody))
    assert.equal(firstBody.nombre.texto, LOGO.brand_name)
    assert.equal(firstBody.sello_nombre.texto, LOGO.brand_name)
    assert.equal(firstBody.sello_nombre.tratamiento, 'mayusculas-amplio')
    assert.equal(firstBody.remaining, 0)
    const second = await askNombre(mf, client, ip)
    assert.equal(second.status, 429)
    assert.equal((await second.json()).error.code, 'quota_exceeded')
    assert.equal(nombreCalls, 4, 'el segundo se rechaza sin llamar a Modal (las 4 llamadas son las del primero)')

    nombreCalls = 0
    const other = newClient()
    const results = await readAll([askNombre(mf, other, ip), askNombre(mf, other, ip)])
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 429], JSON.stringify(results))
    assert.equal(nombreCalls, 4, 'de los dos pedidos a la vez, uno solo llamó a Modal (4 llamadas)')
    assert.deepEqual(nombreUnexpected, [])

    // Neither the text attempts nor the logo ones of that browser are touched.
    const quota = await mf.dispatchFetch(`http://w.example/quota?clientId=${client}`, { headers: { Origin: ORIGIN, 'CF-Connecting-IP': ip } })
    assert.deepEqual(await quota.json(), { remaining: 3, resetAt: null })
  } finally {
    await mf.dispose()
  }
})
