// W6 paso 12, correcciones tras la revisión de Gemini (verificaciones/W6-paso12-revision/reporte.md): S1 a S3, P1, P4, P6 y el
// texto de Nacho del logo vencido, sin React y sin red. El `fetch` es un doble del Worker; los símbolos y los glifos son los reales de
// L0 y de `nombre.py` (tests/fixtures/logo_armado_entrada.json). Ningún test presenta esto como salida de un modelo.
// P2 está en tests/logoArmado.test.ts y P3 en tests/aiApi.test.ts.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AiTransport } from '../src/lib/aiApi.ts'
import { createLogoStore, logoDePropuesta, recolorear } from '../src/lib/aiLogo.ts'
import { VARIANTES } from '../src/lib/logoArmado.ts'
import { claveGlifos } from '../src/lib/logoShape.ts'
import { contentOf, makeRecord, readRecord, signature, type BoardContent, type SavedLogo } from '../src/lib/saved.ts'
import { contornosReales, LOGO_BRIEF, opcionReal, photo, L } from './helpers.ts'

const EXPIRA = 1_893_456_000_000
const TOKEN = `v1.${EXPIRA}.FIRMA-DE-PRUEBA`
const T0 = Date.parse('2026-12-01T00:00:00Z')
const RESET = '2026-12-01T09:00:00Z'
const RESET_MS = Date.parse(RESET)
const CLIENTE = '123e4567-e89b-42d3-a456-426614174000'
const PARES = { titular: 2, texto: 33 }
const OPCIONES = [opcionReal(0), opcionReal(1), opcionReal(2)]
const OK = { opciones: OPCIONES, backend: 'modal', grillas: 1, remaining: 2, resetAt: RESET }
const GLIFOS = contornosReales()
const NOMBRE_OK = { ...GLIFOS, remaining: 4, resetAt: RESET }
const PALETA = ['#090909', '#F1F0E8', '#C7FF3D']

const respond = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body }) as unknown as Response
const falla = (code: string, status: number, extra: Record<string, unknown> = {}) => respond(status, { error: { code, message: 'x' }, ...extra })

/** fetch doble del Worker: cuenta los pedidos y responde lo que decida `answer(url, n)`. */
function fakeWorker(answer: (url: string, n: number) => Response) {
  const calls: { url: string; body: Record<string, unknown> }[] = []
  const fn = (async (url: unknown, init?: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body ?? '{}')) })
    return answer(String(url), calls.length)
  }) as typeof fetch
  return { fn, calls }
}

const guardado = (over: Partial<SavedLogo> = {}): SavedLogo => ({ brief: LOGO_BRIEF, token: TOKEN, elegida: null, ofrecidas: [], glifos: null, ...over })
const conGlifos = (brief = LOGO_BRIEF) => ({ clave: claveGlifos(brief, PARES), ...GLIFOS })

/** Un store con un reloj que el test mueve. */
function storeConReloj(fn: typeof fetch, inicio = T0) {
  const reloj = { ahora: inicio }
  const transport: AiTransport = { baseUrl: 'http://ai.test', fetchFn: fn }
  const store = createLogoStore({ transport, clientId: () => CLIENTE, ahora: () => reloj.ahora })
  return { store, reloj }
}

const turnstile = () => {
  let n = 0
  return { get: async () => `turnstile-${++n}`, usos: () => n }
}

const contenido = (logo: SavedLogo | null): BoardContent => ({
  title: 'Faro',
  template: 'editorial',
  format: 'vertical',
  include: { palette: true, type: true, keywords: true, notes: false },
  notes: null,
  pairOffset: 0,
  fonts: { display: 1, text: 1 },
  typeStyle: { weight: null, leading: 1.5, tracking: 0, uppercase: false },
  palette: null,
  concept: ['faro'],
  photos: [{ photo: photo('a', L), tag: 'faro' }],
  paletteOrigin: 'fotos',
  aiPalette: null,
  ai: null,
  divergenceDismissal: null,
  logo,
  extras: {},
})

/** Un tablero guardado con este `logo` tal cual (aunque no sea un logo bien formado), leído como lo lee saved.ts. */
const registro = (logo: unknown) => ({ ...JSON.parse(JSON.stringify(makeRecord(contenido(null), 'rev12', 1))), logo }) as Record<string, unknown>
const leidoPorSaved = (logo: unknown): SavedLogo | null => readRecord(registro(logo))?.logo ?? null

const conSvgRoto = (tipo: 'script' | 'image' | 'chica') => {
  const o = opcionReal(0)
  if (tipo === 'script') return { ...o, svg: o.svg.replace('<g ', '<script>alert(1)</script><g ') }
  if (tipo === 'image') return { ...o, svg: o.svg.replace('<g ', '<image href="x"/><g ') }
  return { ...o, chica: { ...o.chica, '16': { ...o.chica['16'], svg: '<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>' } } }
}

// ─── S1: restaurar() nunca tira error y lee con los mismos lectores que saved.ts ─────────────────────

const ENTRADAS_RARAS: [string, unknown][] = [
  ['undefined', undefined],
  ['objeto vacío', {}],
  ['un texto', 'string'],
  ['un número', 7],
  ['una lista', []],
  ['sin brief', { token: TOKEN, elegida: OPCIONES[0], ofrecidas: [] }],
  ['solo la elegida', { elegida: OPCIONES[0] }],
  ['token vacío', { brief: LOGO_BRIEF, token: '', elegida: null, ofrecidas: [] }],
  ['token de espacios', { brief: LOGO_BRIEF, token: '   ', elegida: null, ofrecidas: [] }],
  ['elegida sin forma', { brief: LOGO_BRIEF, token: TOKEN, elegida: { svg: '<svg/>' }, ofrecidas: [] }],
  ['ofrecidas null', { brief: LOGO_BRIEF, token: TOKEN, elegida: null, ofrecidas: null }],
  ['ofrecidas que no son huellas', { brief: LOGO_BRIEF, token: TOKEN, elegida: null, ofrecidas: ['xyz'] }],
  ['glifos de basura', { brief: LOGO_BRIEF, token: TOKEN, elegida: null, ofrecidas: [], glifos: 'basura' }],
  ['elegida con <script>', { brief: LOGO_BRIEF, token: TOKEN, elegida: conSvgRoto('script'), ofrecidas: [] }],
  ['elegida con <image>', { brief: LOGO_BRIEF, token: TOKEN, elegida: conSvgRoto('image'), ofrecidas: [] }],
  ['elegida con la chica rota', { brief: LOGO_BRIEF, token: TOKEN, elegida: conSvgRoto('chica'), ofrecidas: [] }],
]

test('S1: restoring anything that is not a whole logo never throws, and gives what saved.ts reads from the same value (no logo if it is not one)', () => {
  for (const [que, valor] of ENTRADAS_RARAS) {
    const { store } = storeConReloj(fakeWorker(() => respond(200, OK)).fn)
    assert.doesNotThrow(() => store.restaurar(valor as never), que)
    assert.deepEqual(store.getSnapshot().guardado, leidoPorSaved(valor), `${que}: el store y saved leen lo mismo`)
  }
  const { store } = storeConReloj(fakeWorker(() => respond(200, OK)).fn)
  store.restaurar({} as never)
  assert.equal(store.getSnapshot().guardado, null)
  assert.equal(store.getSnapshot().motivo, 'sin-propuesta', 'un logo inválido es no tener logo, no un token vencido')
})

test('S1: a logo whose offered fingerprints are null keeps working: asking after it neither throws nor loses the options', async () => {
  const { fn, calls } = fakeWorker(() => respond(200, OK))
  const { store } = storeConReloj(fn)
  store.restaurar({ brief: LOGO_BRIEF, token: TOKEN, elegida: null, ofrecidas: null } as never)
  assert.deepEqual(store.getSnapshot().guardado?.ofrecidas, [])
  await store.pedir(turnstile().get)
  const s = store.getSnapshot()
  assert.equal(calls.length, 1)
  assert.equal(s.estado.status, 'ready')
  assert.deepEqual(s.guardado?.ofrecidas, OPCIONES.map((o) => o.dhash))
  assert.equal(s.opciones.length, 3)
})

// ─── S3: lo guardado y lo que queda en el store coinciden ────────────────────────────────────────────

test('S3: saved.ts drops a chosen option whose SVG does not open in the editor, like the store does', () => {
  for (const tipo of ['script', 'image', 'chica'] as const) {
    const logo = leidoPorSaved({ brief: LOGO_BRIEF, token: TOKEN, elegida: conSvgRoto(tipo), ofrecidas: [OPCIONES[0].dhash] })
    assert.ok(logo, tipo)
    assert.equal(logo.elegida, null, `${tipo}: la elegida se descarta al leer`)
    assert.equal(logo.token, TOKEN, 'el resto del logo queda')
    assert.deepEqual(logo.ofrecidas, [OPCIONES[0].dhash])
  }
  assert.deepEqual(leidoPorSaved({ brief: LOGO_BRIEF, token: TOKEN, elegida: OPCIONES[0], ofrecidas: [] })?.elegida, OPCIONES[0], 'una elegida buena no se toca')
})

test('S3: opening a board whose stored option is broken is not an unsaved change', () => {
  const guardadoEnDisco = registro({ brief: LOGO_BRIEF, token: TOKEN, elegida: conSvgRoto('script'), ofrecidas: [OPCIONES[0].dhash] })
  const abierto = readRecord(guardadoEnDisco)
  assert.ok(abierto)
  const { store } = storeConReloj(fakeWorker(() => respond(200, OK)).fn)
  store.restaurar(abierto.logo) // lo que hace StudioProvider.openSaved
  assert.equal(signature(contenido(store.getSnapshot().guardado)), signature(contentOf(abierto)), 'lo que muestra el store es lo que quedó como guardado')
})

// ─── S2: el vencimiento se mira en el momento de pedir ───────────────────────────────────────────────

test('S2: a token that expires with the tab open stops asking: no Turnstile, no fetch, and the state says so', async () => {
  const { fn, calls } = fakeWorker(() => falla('logo_token_invalid', 403))
  const { store, reloj } = storeConReloj(fn, EXPIRA - 1000)
  store.restaurar(guardado())
  assert.equal(store.getSnapshot().puedePedir, true)
  reloj.ahora = EXPIRA + 5000 // pasa el tiempo con la pestaña abierta, en el mismo store
  const t = turnstile()
  await store.pedir(t.get)
  assert.equal(calls.length, 0, 'ni un pedido con un token que ya venció')
  assert.equal(t.usos(), 0, 'ni un Turnstile gastado')
  const s = store.getSnapshot()
  assert.equal(s.motivo, 'token-vencido')
  assert.equal(s.puedePedir, false)
  assert.deepEqual(s.estado, { status: 'idle' }, 'no es un error del Worker: nunca se le preguntó')
})

test('S2: the same for assembling the full logo: no Turnstile, no fetch, and the snapshot stops saying it can', async () => {
  const { fn, calls } = fakeWorker(() => respond(200, NOMBRE_OK))
  const { store, reloj } = storeConReloj(fn, EXPIRA - 1000)
  store.restaurar(guardado({ elegida: OPCIONES[0], ofrecidas: [OPCIONES[0].dhash] }))
  store.fijarPares(PARES) // los pares ya son los del tablero: armar no los cambia, y el snapshot no se republica por eso
  assert.equal(store.getSnapshot().puedeArmar, true)
  reloj.ahora = EXPIRA + 5000
  const t = turnstile()
  await store.armar(t.get, PARES)
  assert.equal(calls.length, 0)
  assert.equal(t.usos(), 0)
  const s = store.getSnapshot()
  assert.equal(s.motivoArmar, 'token-vencido')
  assert.equal(s.puedeArmar, false)
  assert.deepEqual(s.nombre, { status: 'idle' })
})

// ─── P1: el cupo es del navegador, no del tablero ────────────────────────────────────────────────────

const OTRO = guardado({ brief: { ...LOGO_BRIEF, brand_name: 'Otra marca' } })

test('P1: the logo quota and the "no attempts left" state survive switching board, and end by themselves at resetAt', async () => {
  let n = 0
  const { fn, calls } = fakeWorker(() => (++n === 1 ? falla('quota_exceeded', 429, { remaining: 0, resetAt: RESET }) : respond(200, OK)))
  const { store, reloj } = storeConReloj(fn)
  store.restaurar(guardado())
  const t = turnstile()
  await store.pedir(t.get)
  assert.equal(store.getSnapshot().estado.status, 'sin-intentos')

  store.restaurar(OTRO) // otro tablero, el mismo navegador
  let s = store.getSnapshot()
  assert.deepEqual(s.estado, { status: 'sin-intentos', reason: 'propios', resetAt: RESET })
  assert.deepEqual(s.cupo, { remaining: 0, resetAt: RESET })
  assert.equal(s.puedePedir, false)
  assert.equal(s.motivo, 'sin-intentos')
  await store.pedir(t.get)
  assert.equal(calls.length, 1, 'sin intentos no se vuelve a preguntar desde otro tablero')

  store.restaurar(null) // cerrar el tablero tampoco lo borra
  assert.deepEqual(store.getSnapshot().cupo, { remaining: 0, resetAt: RESET })
  store.restaurar(OTRO)

  reloj.ahora = RESET_MS - 1
  assert.equal(store.getSnapshot().motivo, 'sin-intentos')
  await store.pedir(t.get)
  assert.equal(calls.length, 1, 'un milisegundo antes del reinicio todavía no')

  reloj.ahora = RESET_MS // ya es la hora de volver a intentar, sin recargar la página
  await store.pedir(t.get)
  assert.equal(calls.length, 2, 'en resetAt vuelve a pedir')
  s = store.getSnapshot()
  assert.equal(s.estado.status, 'ready')
  assert.deepEqual(s.cupo, { remaining: 2, resetAt: RESET })
})

test('P1: switching board after the reset time gives a store that can ask, with the quota unknown again', async () => {
  const { fn } = fakeWorker(() => falla('quota_exceeded', 429, { remaining: 0, resetAt: RESET }))
  const { store, reloj } = storeConReloj(fn)
  store.restaurar(guardado())
  await store.pedir(turnstile().get)
  reloj.ahora = RESET_MS + 1000
  store.restaurar(OTRO)
  const s = store.getSnapshot()
  assert.deepEqual(s.estado, { status: 'idle' })
  assert.equal(s.cupo, null, 'un cupo de 0 que ya se reinició no se muestra')
  assert.equal(s.puedePedir, true)
})

test('P1: a global limit with no reset time stays until the page is reloaded (there is nothing to wait for)', async () => {
  const { fn } = fakeWorker(() => falla('global_limit', 429, { remaining: 0, resetAt: null }))
  const { store, reloj } = storeConReloj(fn)
  store.restaurar(guardado())
  await store.pedir(turnstile().get)
  reloj.ahora = T0 + 365 * 24 * 3600 * 1000
  store.restaurar(OTRO)
  assert.deepEqual(store.getSnapshot().estado, { status: 'sin-intentos', reason: 'global', resetAt: null })
  assert.equal(store.getSnapshot().puedePedir, false)
})

test('P1: what is not a quota (an error, a request in flight) does not survive the switch', async () => {
  const { fn } = fakeWorker(() => falla('ai_unavailable', 503, { remaining: 1, resetAt: RESET }))
  const { store } = storeConReloj(fn)
  store.restaurar(guardado())
  await store.pedir(turnstile().get)
  assert.equal(store.getSnapshot().estado.status, 'error')
  store.restaurar(OTRO)
  assert.deepEqual(store.getSnapshot().estado, { status: 'idle' })
  assert.deepEqual(store.getSnapshot().cupo, { remaining: 1, resetAt: RESET }, 'pero el cupo que dijo el Worker sí se conoce')
})

test('P1: the same for /logo-nombre: its quota and its "no attempts left" survive the switch and end at resetAt', async () => {
  let n = 0
  const { fn, calls } = fakeWorker(() => (++n === 1 ? falla('quota_exceeded', 429, { remaining: 0, resetAt: RESET }) : respond(200, NOMBRE_OK)))
  const { store, reloj } = storeConReloj(fn)
  store.restaurar(guardado({ elegida: OPCIONES[0], ofrecidas: [OPCIONES[0].dhash] }))
  const t = turnstile()
  await store.armar(t.get, PARES)
  assert.equal(store.getSnapshot().nombre.status, 'sin-intentos')

  const otro = guardado({ brief: { ...LOGO_BRIEF, brand_name: 'Otra marca' }, elegida: OPCIONES[0], ofrecidas: [OPCIONES[0].dhash] })
  store.restaurar(otro)
  const s = store.getSnapshot()
  assert.deepEqual(s.nombre, { status: 'sin-intentos', reason: 'propios', resetAt: RESET })
  assert.deepEqual(s.cupoNombre, { remaining: 0, resetAt: RESET })
  assert.equal(s.puedeArmar, false)
  assert.equal(s.motivoArmar, 'sin-intentos')
  await store.armar(t.get, PARES)
  assert.equal(calls.length, 1)

  reloj.ahora = RESET_MS
  await store.armar(t.get, PARES)
  assert.equal(calls.length, 2)
  assert.equal(store.getSnapshot().nombre.status, 'ready')
})

// ─── Texto de Nacho: el logo vencido, y un 403 por el token no toca ningún cupo ──────────────────────

test('a 403 for the token leaves the logo quota and the outlined-texts quota as they were (the Worker does not charge it either: worker-ai/test/logo*-endpoint.test.mjs)', async () => {
  let n = 0
  const { fn } = fakeWorker((url) => {
    n++
    if (n <= 2) return url.endsWith('/logo') ? respond(200, OK) : respond(200, NOMBRE_OK)
    return falla('logo_token_invalid', 403) // el Worker no manda cupo en este error: no cobró nada
  })
  const { store } = storeConReloj(fn)
  store.restaurar(guardado())
  await store.pedir(turnstile().get)
  store.elegir(0)
  await store.armar(turnstile().get, PARES)
  assert.deepEqual(store.getSnapshot().cupo, { remaining: 2, resetAt: RESET })
  assert.deepEqual(store.getSnapshot().cupoNombre, { remaining: 4, resetAt: RESET })

  await store.pedir(turnstile().get) // 403 de /logo
  assert.deepEqual(store.getSnapshot().estado, { status: 'error', code: 'logo_token_invalid' })
  assert.deepEqual(store.getSnapshot().cupo, { remaining: 2, resetAt: RESET }, 'el 403 no descuenta el logo del día')
  assert.deepEqual(store.getSnapshot().cupoNombre, { remaining: 4, resetAt: RESET })

  // y un 403 de /logo-nombre (otro store, con un token que el Worker ya rechazó antes de armar)
  const otro = storeConReloj(fakeWorker((url) => (url.endsWith('/logo-nombre') ? falla('logo_token_invalid', 403) : respond(200, OK))).fn)
  otro.store.restaurar(guardado({ elegida: OPCIONES[0], ofrecidas: [OPCIONES[0].dhash] }))
  await otro.store.pedir(turnstile().get)
  await otro.store.armar(turnstile().get, PARES)
  assert.deepEqual(otro.store.getSnapshot().nombre, { status: 'error', code: 'logo_token_invalid' })
  assert.equal(otro.store.getSnapshot().cupoNombre, null, 'sin cupo conocido sigue sin cupo conocido: no se inventa un descuento')
  assert.deepEqual(otro.store.getSnapshot().cupo, { remaining: 2, resetAt: RESET })
  assert.equal(otro.store.getSnapshot().motivoArmar, 'token-vencido')
})

// ─── P4: el recoloreado solo toca el pintado de los <path> ───────────────────────────────────────────

const sinPaths = (svg: string) => svg.replace(/<path\b[^>]*>/g, '<path/>')

test('P4: recoloring does not touch text that looks like paint outside a <path>', () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><title>Faro fill="#000000" stroke="#000000"</title><path d="M0 0L1 1Z" fill="#000000" stroke="#000000"/></svg>'
  const out = recolorear(svg, '#123456')
  assert.equal(out, '<svg xmlns="http://www.w3.org/2000/svg"><title>Faro fill="#000000" stroke="#000000"</title><path d="M0 0L1 1Z" fill="#123456" stroke="#123456"/></svg>')
})

test('P4: on the 8 variants of a full logo whose name writes fill="#000000", only the paint of the paths changes', () => {
  const brief = { ...LOGO_BRIEF, brand_name: 'Faro fill="#000000"' }
  const { store } = storeConReloj(fakeWorker(() => respond(200, OK)).fn)
  store.restaurar(guardado({ brief, elegida: OPCIONES[0], ofrecidas: [OPCIONES[0].dhash], glifos: conGlifos(brief) }))
  store.fijarPares(PARES)
  const armado = store.armado(PALETA)
  assert.ok(armado, 'el logo completo arma')
  for (const v of VARIANTES) {
    const svg: string = armado.variantes[v].svg
    assert.ok(svg.includes('<title>Faro fill="#000000"</title>'), `${v}: el título lleva el texto escrito`)
    const out = recolorear(svg, '#123456')
    assert.equal(sinPaths(out), sinPaths(svg), `${v}: fuera de los <path> no cambia nada`)
    const paths = out.match(/<path\b[^>]*>/g) ?? []
    assert.ok(paths.length > 0, v)
    for (const tag of paths) {
      for (const pintado of tag.match(/(?:fill|stroke)="#[0-9a-f]{6}"/g) ?? []) assert.ok(pintado.endsWith('"#123456"'), `${v}: ${pintado}`)
    }
  }
})

// ─── P6: lo que el schema exige no vacío no se acepta vacío ni de espacios ───────────────────────────

const CAMPOS_NO_VACIOS = ['brand_name', 'subject', 'style', 'texto_sello', 'tagline'] as const

test('P6: a brief with an empty or blank required text is not a logo, in storage, in a proposal and in a restore', () => {
  for (const campo of CAMPOS_NO_VACIOS) {
    for (const vacio of ['', '   ', '\n\t ']) {
      const brief = { ...LOGO_BRIEF, [campo]: vacio }
      const que = `${campo} = ${JSON.stringify(vacio)}`
      assert.equal(leidoPorSaved({ brief, token: TOKEN, elegida: null, ofrecidas: [] }), null, `saved: ${que}`)
      assert.equal(logoDePropuesta({ brandbook: { logo: brief }, logo_token: TOKEN }), null, `propuesta: ${que}`)
      const { store } = storeConReloj(fakeWorker(() => respond(200, OK)).fn)
      store.restaurar({ brief, token: TOKEN, elegida: null, ofrecidas: [], glifos: null })
      assert.equal(store.getSnapshot().guardado, null, `restaurar: ${que}`)
    }
  }
  assert.ok(leidoPorSaved({ brief: LOGO_BRIEF, token: TOKEN, elegida: null, ofrecidas: [] }), 'el brief bueno sigue siendo un logo')
})

test('P6: a token of only spaces is not a token, in storage, in a proposal and in a restore', () => {
  for (const token of ['', ' ', '   ', '\n']) {
    const que = JSON.stringify(token)
    assert.equal(leidoPorSaved({ brief: LOGO_BRIEF, token, elegida: null, ofrecidas: [] }), null, `saved: ${que}`)
    assert.equal(logoDePropuesta({ brandbook: { logo: LOGO_BRIEF }, logo_token: token }), null, `propuesta: ${que}`)
    const { store } = storeConReloj(fakeWorker(() => respond(200, OK)).fn)
    store.restaurar({ brief: LOGO_BRIEF, token, elegida: null, ofrecidas: [], glifos: null })
    assert.equal(store.getSnapshot().guardado, null, `restaurar: ${que}`)
  }
})

test('P2: a palette of one color is refused by the preview with a clear error, like an empty one', () => {
  const { store } = storeConReloj(fakeWorker(() => respond(200, OK)).fn)
  store.restaurar(guardado({ elegida: OPCIONES[0], ofrecidas: [OPCIONES[0].dhash] }))
  assert.throws(() => store.vista(['#000000']), /al menos 2 colores/)
  assert.throws(() => store.descarga(['#000000']), /al menos 2 colores/)
  assert.throws(() => store.vista([]), /paleta/)
  assert.ok(store.vista(PALETA))
})

test('P1: after the reset time, switching board gives /logo-nombre a store that can assemble, with its quota unknown again', async () => {
  const { fn } = fakeWorker(() => falla('quota_exceeded', 429, { remaining: 0, resetAt: RESET }))
  const { store, reloj } = storeConReloj(fn)
  store.restaurar(guardado({ elegida: OPCIONES[0], ofrecidas: [OPCIONES[0].dhash] }))
  await store.armar(turnstile().get, PARES)
  assert.deepEqual(store.getSnapshot().cupoNombre, { remaining: 0, resetAt: RESET })
  reloj.ahora = RESET_MS + 1000
  store.restaurar(guardado({ brief: { ...LOGO_BRIEF, brand_name: 'Otra marca' }, elegida: OPCIONES[0], ofrecidas: [OPCIONES[0].dhash] }))
  const s = store.getSnapshot()
  assert.deepEqual(s.nombre, { status: 'idle' })
  assert.equal(s.cupoNombre, null, 'un cupo de 0 que ya se reinició no se muestra')
  assert.equal(s.puedeArmar, true)
})
