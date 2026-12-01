// W6 paso 12: la lógica del logo en la web (src/lib/aiLogo.ts), sin React y sin red.
// El `fetch` es un doble del Worker; los SVG de las opciones son símbolos reales de L0 ya procesados
// (tests/fixtures/logo_armado_entrada.json). Ningún test presenta esto como salida de un modelo.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AiTransport } from '../src/lib/aiApi.ts'
import { createLogoStore, logoDePropuesta, nombreArchivo, recolorear, type LogoSnapshot } from '../src/lib/aiLogo.ts'
import { contraste, masClaro, masOscuro } from '../src/lib/logoArmado.ts'
import { makeRecord, readBoards, signature, contentOf, writeBoards, type BoardContent, type KeyValue, type SavedLogo } from '../src/lib/saved.ts'
import { svgEditable } from '../src/lib/svgEditable.ts'
import { TurnstileError } from '../src/lib/turnstileError.ts'
import { LOGO_BRIEF, opcionReal, photo, L } from './helpers.ts'

const EXPIRA = 1_893_456_000_000 // el vencimiento que lleva el token de prueba
const TOKEN = `v1.${EXPIRA}.FIRMA-DE-PRUEBA`
// antes del resetAt de los dobles (2026-12-01T09:00:00Z): un "sin intentos" dura hasta ese momento
const AHORA = 1_760_000_000_000
const CLIENTE = '123e4567-e89b-42d3-a456-426614174000'
const OPCIONES = [opcionReal(0), opcionReal(1), opcionReal(2)]
const OK = { opciones: OPCIONES, backend: 'modal', grillas: 1, remaining: 0, resetAt: '2026-12-01T09:00:00Z' }

const respond = (status: number, body: unknown) =>
  ({ ok: status >= 200 && status < 300, status, json: async () => body }) as unknown as Response

/** fetch doble: cuenta pedidos y responde lo que se le dé (o lo que decida `answer(n)`). */
function fakeFetch(answer: Response | Error | ((n: number) => Promise<Response>)) {
  const calls: { url: string; body: Record<string, unknown> }[] = []
  const fn = (async (url: unknown, init?: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body ?? '{}')) })
    if (typeof answer === 'function') return answer(calls.length)
    if (answer instanceof Error) throw answer
    return answer
  }) as typeof fetch
  return { fn, calls }
}

const guardado = (over: Partial<SavedLogo> = {}): SavedLogo => ({ brief: LOGO_BRIEF, token: TOKEN, elegida: null, ofrecidas: [], glifos: null, ...over })

function nuevoStore(fn: typeof fetch, over: { baseUrl?: string | null; ahora?: number } = {}) {
  const transport: AiTransport = { baseUrl: over.baseUrl === undefined ? 'http://ai.test' : over.baseUrl, fetchFn: fn }
  return createLogoStore({ transport, clientId: () => CLIENTE, ahora: () => over.ahora ?? AHORA })
}

const turnstile = () => {
  let n = 0
  return { get: async () => `turnstile-${++n}`, usos: () => n }
}

const PALETAS = [
  ['#3B2618', '#7B5137', '#C69C72', '#EADBC8', '#141414'],
  ['#090909', '#F1F0E8', '#C7FF3D'],
  ['#7B2D26', '#D9A441', '#F0E2C3', '#2F4858', '#B5714F'],
  ['#2D1E2F', '#6B2D5C', '#F26A4F', '#F7B267', '#FCE9D7'],
  ['#E4FF1A', '#FF1F8E', '#1A1AFF', '#0B0B0B', '#F2F2F2'],
]

// ─── Estados y quién puede pedir ────────────────────────────────────────────

test('a fresh store is idle, has no logo and cannot ask: there is no proposal yet', async () => {
  const { fn, calls } = fakeFetch(respond(200, OK))
  const store = nuevoStore(fn)
  const s = store.getSnapshot()
  assert.equal(s.estado.status, 'idle')
  assert.equal(s.guardado, null)
  assert.deepEqual(s.opciones, [])
  assert.equal(s.cupo, null, 'el cupo de logos no se conoce hasta la primera respuesta')
  assert.equal(s.puedePedir, false)
  assert.equal(s.motivo, 'sin-propuesta')
  await store.pedir(turnstile().get)
  assert.equal(calls.length, 0, 'sin propuesta no se pide nada')
  assert.equal(store.getSnapshot().estado.status, 'idle')
})

test('with a live token it can ask; at or after the expiry it cannot, and asking fetches nothing', async () => {
  const { fn, calls } = fakeFetch(respond(200, OK))
  const vigente = nuevoStore(fn, { ahora: EXPIRA - 1 })
  vigente.restaurar(guardado())
  assert.equal(vigente.getSnapshot().puedePedir, true)
  assert.equal(vigente.getSnapshot().motivo, null)
  for (const ahora of [EXPIRA, EXPIRA + 1]) {
    const vencido = nuevoStore(fn, { ahora })
    vencido.restaurar(guardado())
    assert.equal(vencido.getSnapshot().puedePedir, false, `ahora = vencimiento ${ahora - EXPIRA >= 0 ? '+' : ''}${ahora - EXPIRA}`)
    assert.equal(vencido.getSnapshot().motivo, 'token-vencido')
    await vencido.pedir(turnstile().get)
  }
  assert.equal(calls.length, 0)
})

test('a token that does not look like one counts as expired', () => {
  const store = nuevoStore(fakeFetch(respond(200, OK)).fn)
  store.restaurar(guardado({ token: 'cualquier-cosa' }))
  assert.equal(store.getSnapshot().motivo, 'token-vencido')
})

// ─── Pedir ──────────────────────────────────────────────────────────────────

test('asking sends the brief, the token, the clientId and a fresh Turnstile token, and ends ready with the options and the logo quota', async () => {
  const { fn, calls } = fakeFetch(respond(200, OK))
  const store = nuevoStore(fn)
  store.restaurar(guardado())
  const estados: string[] = []
  store.subscribe(() => estados.push(store.getSnapshot().estado.status))
  const t = turnstile()
  const pedido = store.pedir(t.get)
  assert.equal(store.getSnapshot().estado.status, 'loading')
  await pedido
  assert.deepEqual(calls[0].body, { clientId: CLIENTE, turnstileToken: 'turnstile-1', logo: LOGO_BRIEF, logo_token: TOKEN })
  const s = store.getSnapshot()
  assert.equal(s.estado.status, 'ready')
  assert.deepEqual(s.opciones, OPCIONES)
  assert.deepEqual(s.cupo, { remaining: 0, resetAt: '2026-12-01T09:00:00Z' })
  assert.deepEqual(s.guardado?.ofrecidas, OPCIONES.map((o) => o.dhash), 'las huellas ofrecidas quedan para guardar')
  assert.equal(s.guardado?.elegida, null)
  assert.deepEqual(estados, ['loading', 'ready'])
})

test('a second ask while one is running is ignored', async () => {
  const pendientes: ((r: Response) => void)[] = []
  const { fn, calls } = fakeFetch(() => new Promise<Response>((resolve) => pendientes.push(resolve)))
  const store = nuevoStore(fn)
  store.restaurar(guardado())
  const t = turnstile()
  const primero = store.pedir(t.get)
  await new Promise((resolve) => setImmediate(resolve))
  const segundo = store.pedir(t.get)
  await new Promise((resolve) => setImmediate(resolve))
  for (const soltar of pendientes) soltar(respond(200, OK)) // si el segundo pedido existiera, también se suelta: el test no se cuelga
  await Promise.all([primero, segundo])
  assert.equal(calls.length, 1)
  assert.equal(t.usos(), 1)
})

test('choosing an option keeps it whole in the saved logo; a bad index changes nothing', async () => {
  const store = nuevoStore(fakeFetch(respond(200, OK)).fn)
  store.restaurar(guardado())
  await store.pedir(turnstile().get)
  assert.equal(store.elegir(1), true)
  assert.deepEqual(store.getSnapshot().guardado?.elegida, OPCIONES[1])
  const antes = store.getSnapshot()
  for (const malo of [-1, 3, 1.5, NaN]) assert.equal(store.elegir(malo), false, String(malo))
  assert.equal(store.getSnapshot(), antes, 'un índice malo no mueve el estado')
  assert.equal(store.elegir(2), true)
  assert.deepEqual(store.getSnapshot().guardado?.elegida, OPCIONES[2])
})

// ─── 0 pedidos al cambiar la paleta ─────────────────────────────────────────

test('changing the palette asks for nothing: 1 request in total, with 5 palettes recolored and downloaded', async () => {
  const { fn, calls } = fakeFetch(respond(200, OK))
  const store = nuevoStore(fn)
  store.restaurar(guardado())
  const t = turnstile()
  await store.pedir(t.get)
  store.elegir(0)
  assert.equal(calls.length, 1)
  const colores = new Set<string>()
  for (const paleta of PALETAS) {
    const v = store.vista(paleta)
    const d = store.descarga(paleta)
    assert.ok(v && d)
    colores.add(v.color)
  }
  assert.equal(colores.size, 5, 'cada paleta da su color: el recoloreo se hizo de verdad')
  assert.equal(calls.length, 1, 'cero pedidos nuevos al cambiar la paleta')
  assert.equal(t.usos(), 1, 'ni un token de Turnstile nuevo')
  assert.equal(store.getSnapshot().estado.status, 'ready', 'y el estado no se movió')
})

// ─── Recolorear y descargar ─────────────────────────────────────────────────

test('the view recolors with the darkest color of the palette, over the lightest, and only changes the paint', async () => {
  const store = nuevoStore(fakeFetch(respond(200, OK)).fn)
  store.restaurar(guardado())
  await store.pedir(turnstile().get)
  store.elegir(0)
  const original = OPCIONES[0]
  for (const paleta of PALETAS) {
    const v = store.vista(paleta)!
    const color = masOscuro(paleta).toLowerCase()
    assert.equal(v.color, color)
    assert.equal(v.fondo, masClaro(paleta).toLowerCase())
    assert.equal(v.contraste, contraste(masOscuro(paleta), masClaro(paleta)))
    assert.deepEqual(svgEditable(v.grande, { fill: color, topeNodos: 330 }), [], 'el grande sigue siendo editable')
    assert.deepEqual(svgEditable(v.chica['16'], { fill: color }), [])
    assert.deepEqual(svgEditable(v.chica['32'], { fill: color }), [])
    assert.equal(v.grande.replaceAll(color, '#000000'), original.svg, 'solo cambió el color, la geometría es la misma')
    assert.equal(v.chica['16'].replaceAll(color, '#000000'), original.chica['16'].svg)
    assert.ok(v.grande.includes(`fill="${color}"`) && v.chica['16'].includes(`stroke="${color}"`), 'fill y stroke del chico, los dos')
  }
})

test('the view is null without a chosen option, and an empty palette is an error, not a guess', async () => {
  const store = nuevoStore(fakeFetch(respond(200, OK)).fn)
  assert.equal(store.vista(PALETAS[0]), null)
  assert.equal(store.descarga(PALETAS[0]), null)
  store.restaurar(guardado({ elegida: OPCIONES[0] }))
  assert.throws(() => store.vista([]), /paleta/)
})

test('the download is the chosen symbol in the palette color, named after the brand, and opens in the editor', async () => {
  const store = nuevoStore(fakeFetch(respond(200, OK)).fn)
  store.restaurar(guardado({ elegida: OPCIONES[2] }))
  const d = store.descarga(PALETAS[2])!
  const color = masOscuro(PALETAS[2]).toLowerCase()
  assert.equal(d.nombre, 'faro-simbolo.svg')
  assert.equal(d.tipo, 'image/svg+xml')
  assert.deepEqual(svgEditable(d.svg, { fill: color, topeNodos: 330 }), [])
  assert.ok(d.svg.includes('data-ah-variante="simbolo"'))
  assert.ok(d.svg.includes('data-ah-dhash="' + OPCIONES[2].dhash + '"'), 'la huella viaja en el archivo')
})

test('a rough logo is downloaded against its own node cap, a detailed one without cap', () => {
  const store = nuevoStore(fakeFetch(respond(200, OK)).fn)
  store.restaurar(guardado({ brief: { ...LOGO_BRIEF, texture: 'rough' }, elegida: opcionReal(0, { textura: 'rough' }) }))
  assert.ok(store.descarga(PALETAS[0]))
  const s = opcionReal(0).svg
  const path = /<path id="ah-simbolo-01"[^>]*\/>/.exec(s)![0]
  const extra = Array.from({ length: 3 }, (_, i) => path.replace('ah-simbolo-01', `ah-simbolo-0${i + 2}`)).join('\n    ')
  const pesado = opcionReal(0, { svg: s.replace(path, `${path}\n    ${extra}`) }) // 728 nodos: pasa de 330, no de 1.000
  const limpio = nuevoStore(fakeFetch(respond(200, OK)).fn)
  limpio.restaurar(guardado({ elegida: pesado }))
  assert.equal(limpio.getSnapshot().guardado?.elegida, null, 'con tope 330 una elegida de 728 nodos no se restaura')
  const rough = nuevoStore(fakeFetch(respond(200, OK)).fn)
  rough.restaurar(guardado({ brief: { ...LOGO_BRIEF, texture: 'rough' }, elegida: pesado }))
  assert.ok(rough.descarga(PALETAS[0]), 'con tope 1.000 sí')
  const detailed = nuevoStore(fakeFetch(respond(200, OK)).fn)
  detailed.restaurar(guardado({ brief: { ...LOGO_BRIEF, detail: 'detailed' }, elegida: pesado }))
  assert.ok(detailed.descarga(PALETAS[0]), 'detailed no tiene tope')
})

test('the file name is the brand name without accents or symbols', () => {
  assert.equal(nombreArchivo('Faro'), 'faro-simbolo.svg')
  assert.equal(nombreArchivo('Ñandú & Co.'), 'nandu-co-simbolo.svg')
  assert.equal(nombreArchivo('  --  '), 'logo-simbolo.svg')
  assert.equal(nombreArchivo('../../etc/passwd'), 'etc-passwd-simbolo.svg')
  assert.equal(nombreArchivo('A'.repeat(100)), `${'a'.repeat(40)}-simbolo.svg`)
})

test('recolorear only touches the fill and stroke of the paths', () => {
  const svg = opcionReal(0).chica['16'].svg
  const rojo = recolorear(svg, '#FF0000')
  assert.ok(rojo.includes('fill="#ff0000"') && rojo.includes('stroke="#ff0000"'), 'en minúsculas, como pide svg_editable')
  assert.ok(!rojo.includes('#000000'))
  assert.equal(rojo.length, svg.length)
  assert.throws(() => recolorear(svg, 'rojo'), /color/)
  assert.throws(() => recolorear(svg, '#FFF'), /color/)
})

// ─── Fallas ─────────────────────────────────────────────────────────────────

test('each failure lands in its state with the logo quota, and nothing already chosen is lost', async () => {
  const casos: [number, string, string][] = [
    [429, 'quota_exceeded', 'sin-intentos'],
    [429, 'global_limit', 'sin-intentos'],
    [502, 'ai_invalid_output', 'error'],
    [503, 'ai_unavailable', 'error'],
    [403, 'captcha_failed', 'error'],
    [403, 'logo_token_invalid', 'error'],
  ]
  for (const [status, code, estado] of casos) {
    const { fn } = fakeFetch(respond(status, { error: { code, message: 'x' }, remaining: 0, resetAt: '2026-12-01T09:00:00Z' }))
    const store = nuevoStore(fn)
    store.restaurar(guardado({ elegida: OPCIONES[0], ofrecidas: [OPCIONES[0].dhash] }))
    await store.pedir(turnstile().get)
    const s = store.getSnapshot()
    assert.equal(s.estado.status, estado, code)
    if (s.estado.status === 'sin-intentos') {
      assert.equal(s.estado.reason, code === 'global_limit' ? 'global' : 'propios')
      assert.equal(s.estado.resetAt, '2026-12-01T09:00:00Z')
      assert.equal(s.puedePedir, false)
      assert.equal(s.motivo, 'sin-intentos')
    }
    if (s.estado.status === 'error') assert.equal(s.estado.code, code)
    assert.deepEqual(s.cupo, { remaining: 0, resetAt: '2026-12-01T09:00:00Z' }, 'el cupo de logos sale también del error')
    assert.deepEqual(s.guardado?.elegida, OPCIONES[0], 'la elegida no se pierde')
  }
})

test('a rejected token (403 logo_token_invalid) cannot be asked with again; any other error can be retried', async () => {
  const rechazado = nuevoStore(fakeFetch(respond(403, { error: { code: 'logo_token_invalid', message: 'x' } })).fn)
  rechazado.restaurar(guardado())
  await rechazado.pedir(turnstile().get)
  assert.equal(rechazado.getSnapshot().puedePedir, false)
  assert.equal(rechazado.getSnapshot().motivo, 'token-vencido')
  let n = 0
  const { fn, calls } = fakeFetch(async () => (++n === 1 ? respond(502, { error: { code: 'ai_invalid_output', message: 'x' } }) : respond(200, OK)))
  const reintento = nuevoStore(fn)
  reintento.restaurar(guardado())
  await reintento.pedir(turnstile().get)
  assert.equal(reintento.getSnapshot().estado.status, 'error')
  assert.equal(reintento.getSnapshot().puedePedir, true)
  await reintento.pedir(turnstile().get)
  assert.equal(reintento.getSnapshot().estado.status, 'ready')
  assert.equal(calls.length, 2)
})

test('Turnstile failing is captcha_failed (or network if the script did not load) and nothing is fetched', async () => {
  const { fn, calls } = fakeFetch(respond(200, OK))
  const a = nuevoStore(fn)
  a.restaurar(guardado())
  await a.pedir(async () => {
    throw new TurnstileError('challenge')
  })
  assert.deepEqual(a.getSnapshot().estado, { status: 'error', code: 'captcha_failed' })
  const b = nuevoStore(fn)
  b.restaurar(guardado())
  await b.pedir(async () => {
    throw new TurnstileError('script')
  })
  assert.deepEqual(b.getSnapshot().estado, { status: 'error', code: 'network' })
  assert.equal(calls.length, 0)
})

test('a restore while a request runs drops the late answer: it belongs to a logo that is gone', async () => {
  let soltar: (r: Response) => void = () => undefined
  const { fn } = fakeFetch(() => new Promise<Response>((resolve) => (soltar = resolve)))
  const store = nuevoStore(fn)
  store.restaurar(guardado())
  const pedido = store.pedir(turnstile().get)
  await new Promise((resolve) => setImmediate(resolve))
  const otro = guardado({ brief: { ...LOGO_BRIEF, brand_name: 'Otra marca' } })
  store.restaurar(otro)
  soltar(respond(200, OK))
  await pedido
  const s = store.getSnapshot()
  assert.equal(s.estado.status, 'idle')
  assert.deepEqual(s.guardado, otro, 'el logo nuevo queda como se restauró, sin las huellas del viejo')
  assert.deepEqual(s.opciones, [])
  store.restaurar(null)
  assert.equal(store.getSnapshot().guardado, null)
})

test('a stored chosen option that no longer opens in the editor is dropped on restore, the rest stays', () => {
  const store = nuevoStore(fakeFetch(respond(200, OK)).fn)
  const roto = { ...OPCIONES[0], svg: OPCIONES[0].svg.replace('<g ', '<image href="x"/><g ') }
  store.restaurar(guardado({ elegida: roto, ofrecidas: ['0123456789abcdef'] }))
  const s = store.getSnapshot()
  assert.equal(s.guardado?.elegida, null)
  assert.equal(s.guardado?.token, TOKEN)
  assert.deepEqual(s.guardado?.ofrecidas, ['0123456789abcdef'])
})

test('an unexpected error is not swallowed: it ends in an error state and is rethrown', async () => {
  const { fn } = fakeFetch(respond(200, OK))
  const explota = createLogoStore({
    transport: { baseUrl: 'http://ai.test', fetchFn: fn },
    clientId: () => {
      throw new Error('crypto roto')
    },
    ahora: () => AHORA,
  })
  explota.restaurar(guardado())
  await assert.rejects(explota.pedir(turnstile().get), /crypto roto/)
  assert.equal(explota.getSnapshot().estado.status, 'error', 'no queda cargando para siempre')
  const widget = nuevoStore(fn)
  widget.restaurar(guardado())
  await assert.rejects(
    widget.pedir(async () => {
      throw new Error('widget roto')
    }),
    /widget roto/,
  )
  assert.equal(widget.getSnapshot().estado.status, 'error')
})

// ─── D8: con el Worker apagado, el resto sigue andando ──────────────────────

const content = (logo: SavedLogo | null): BoardContent => ({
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

class Memoria implements KeyValue {
  data = new Map<string, string>()
  getItem(k: string) {
    return this.data.get(k) ?? null
  }
  setItem(k: string, v: string) {
    this.data.set(k, v)
  }
}

test('Worker off (D8): asking ends in a network error without throwing, and the chosen logo still shows, downloads and saves', async () => {
  const { fn, calls } = fakeFetch(new TypeError('fetch failed'))
  const store = nuevoStore(fn)
  store.restaurar(guardado({ elegida: OPCIONES[1], ofrecidas: OPCIONES.map((o) => o.dhash) }))
  await store.pedir(turnstile().get) // no lanza
  assert.equal(calls.length, 1)
  const s: LogoSnapshot = store.getSnapshot()
  assert.deepEqual(s.estado, { status: 'error', code: 'network' })
  assert.ok(store.vista(PALETAS[0]), 'el logo elegido se sigue viendo')
  assert.ok(store.descarga(PALETAS[0]), 'y se sigue descargando')
  // y el proyecto se guarda y se abre igual que si nada hubiera pasado
  const memoria = new Memoria()
  const c = content(s.guardado)
  assert.equal(writeBoards(memoria, [makeRecord(c, 'd8', 1)]), 'ok')
  const [abierto] = readBoards(memoria)
  assert.deepEqual(abierto.logo, s.guardado)
  assert.equal(signature(contentOf(abierto)), signature(c))
})

test('without a configured Worker nothing is fetched at all', async () => {
  const { fn, calls } = fakeFetch(respond(200, OK))
  const store = nuevoStore(fn, { baseUrl: null })
  store.restaurar(guardado())
  await store.pedir(turnstile().get)
  assert.equal(calls.length, 0)
  assert.deepEqual(store.getSnapshot().estado, { status: 'error', code: 'not_configured' })
})

// ─── Suscripción (para useSyncExternalStore) ────────────────────────────────

test('the snapshot is stable between changes and subscribers hear every change until they leave', async () => {
  const store = nuevoStore(fakeFetch(respond(200, OK)).fn)
  let oidos = 0
  const salir = store.subscribe(() => oidos++)
  assert.equal(store.getSnapshot(), store.getSnapshot(), 'misma referencia si nada cambió')
  store.restaurar(guardado())
  assert.equal(oidos, 1)
  await store.pedir(turnstile().get)
  assert.equal(oidos, 3, 'loading y ready')
  store.elegir(0)
  assert.equal(oidos, 4)
  salir()
  store.elegir(1)
  assert.equal(oidos, 4, 'ya no escucha')
})

// ─── De la propuesta al proyecto ────────────────────────────────────────────

test('the logo of an applied proposal is its brief and its token, with nothing chosen yet', () => {
  assert.deepEqual(logoDePropuesta({ brandbook: { logo: LOGO_BRIEF }, logo_token: TOKEN }), { brief: LOGO_BRIEF, token: TOKEN, elegida: null, ofrecidas: [], glifos: null })
})

test('a proposal without a usable logo or token gives no logo (an older Worker, a broken answer)', () => {
  assert.equal(logoDePropuesta({ brandbook: {}, logo_token: TOKEN }), null)
  assert.equal(logoDePropuesta({ brandbook: { logo: { ...LOGO_BRIEF, stroke: 'thin' } }, logo_token: TOKEN }), null)
  assert.equal(logoDePropuesta({ brandbook: { logo: LOGO_BRIEF } }), null)
  assert.equal(logoDePropuesta({ brandbook: { logo: LOGO_BRIEF }, logo_token: '' }), null)
  assert.equal(logoDePropuesta({ brandbook: { logo: LOGO_BRIEF }, logo_token: 7 }), null)
})

test('restoring a saved logo gives back the same logo: reopening a project is not an unsaved change', () => {
  const store = nuevoStore(fakeFetch(respond(200, OK)).fn)
  const g = guardado({ elegida: OPCIONES[1], ofrecidas: OPCIONES.map((o) => o.dhash) })
  store.restaurar(g)
  assert.deepEqual(store.getSnapshot().guardado, g)
  assert.equal(signature(content(store.getSnapshot().guardado)), signature(content(g)))
})
