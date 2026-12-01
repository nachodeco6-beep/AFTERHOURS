// W6 paso 12c: el logo completo en la web (src/lib/aiLogo.ts: armar, armado, descargas), sin React y sin red.
// El `fetch` es un doble del Worker; el símbolo es un símbolo real de L0 y los glifos son los reales de `nombre.py`
// (tests/fixtures/logo_armado_entrada.json). Ningún test presenta esto como salida de un modelo.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AiTransport } from '../src/lib/aiApi.ts'
import { createLogoStore, nombreVariante, paresDeTablero, type LogoSnapshot } from '../src/lib/aiLogo.ts'
import { masOscuro, PLANTILLAS, VARIANTES } from '../src/lib/logoArmado.ts'
import { claveGlifos } from '../src/lib/logoShape.ts'
import type { SavedLogo } from '../src/lib/saved.ts'
import { svgEditable } from '../src/lib/svgEditable.ts'
import { TurnstileError } from '../src/lib/turnstileError.ts'
import { contornosReales, LOGO_BRIEF, opcionReal } from './helpers.ts'

const EXPIRA = 1_893_456_000_000
const TOKEN = `v1.${EXPIRA}.FIRMA-DE-PRUEBA`
// antes del resetAt de los dobles (2026-12-01T09:00:00Z): un "sin intentos" dura hasta ese momento
const AHORA = 1_760_000_000_000
const CLIENTE = '123e4567-e89b-42d3-a456-426614174000'
const PARES = { titular: 2, texto: 33 }
const GLIFOS = contornosReales()
const NOMBRE_OK = { ...GLIFOS, remaining: 4, resetAt: '2026-12-01T09:00:00Z' }
const ELEGIDA = opcionReal(0)
const PALETAS = [
  ['#3B2618', '#7B5137', '#C69C72', '#EADBC8', '#141414'],
  ['#090909', '#F1F0E8', '#C7FF3D'],
  ['#7B2D26', '#D9A441', '#F0E2C3', '#2F4858', '#B5714F'],
  ['#2D1E2F', '#6B2D5C', '#F26A4F', '#F7B267', '#FCE9D7'],
  ['#E4FF1A', '#FF1F8E', '#1A1AFF', '#0B0B0B', '#F2F2F2'],
]

const respond = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body }) as unknown as Response

/** fetch doble del Worker: cuenta los pedidos de cada ruta y responde lo que se le dé. */
function fakeWorker(nombre: Response | Error | ((n: number) => Promise<Response>) = respond(200, NOMBRE_OK)) {
  const calls: { url: string; body: Record<string, unknown> }[] = []
  const fn = (async (url: unknown, init?: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body ?? '{}')) })
    const n = calls.length
    if (!String(url).endsWith('/logo-nombre')) throw new Error(`pedido no esperado a ${String(url)}`)
    if (typeof nombre === 'function') return nombre(n)
    if (nombre instanceof Error) throw nombre
    return nombre
  }) as typeof fetch
  return { fn, calls }
}

const saved = (over: Partial<SavedLogo> = {}): SavedLogo => ({ brief: LOGO_BRIEF, token: TOKEN, elegida: ELEGIDA, ofrecidas: [ELEGIDA.dhash], glifos: null, ...over })
const conGlifos = (brief = LOGO_BRIEF, pares = PARES) => ({ clave: claveGlifos(brief, pares), ...GLIFOS })

function nuevoStore(fn: typeof fetch, over: { baseUrl?: string | null; ahora?: number } = {}) {
  const transport: AiTransport = { baseUrl: over.baseUrl === undefined ? 'http://ai.test' : over.baseUrl, fetchFn: fn }
  return createLogoStore({ transport, clientId: () => CLIENTE, ahora: () => over.ahora ?? AHORA })
}

const turnstile = () => {
  let n = 0
  return { get: async () => `turnstile-${++n}`, usos: () => n }
}

const falla = (code: string, status: number, extra: Record<string, unknown> = {}) => respond(status, { error: { code, message: 'x' }, ...extra })

// ─── La clave de lo que ya se tiene ─────────────────────────────────────────

test('the key of the glyphs changes with each of the 6 inputs and with the font setup of `textos`', () => {
  const base = claveGlifos(LOGO_BRIEF, PARES)
  const otros: [string, string][] = [
    ['brand_name', claveGlifos({ ...LOGO_BRIEF, brand_name: 'Otro' }, PARES)],
    ['tagline', claveGlifos({ ...LOGO_BRIEF, tagline: 'Otra frase' }, PARES)],
    ['texto_sello', claveGlifos({ ...LOGO_BRIEF, texto_sello: 'OTRO SELLO' }, PARES)],
    ['tratamiento_texto', claveGlifos({ ...LOGO_BRIEF, tratamiento_texto: 'mayusculas-amplio' }, PARES)],
    ['par_titular', claveGlifos(LOGO_BRIEF, { ...PARES, titular: 3 })],
    ['par_texto', claveGlifos(LOGO_BRIEF, { ...PARES, texto: 34 })],
    ['textos', claveGlifos(LOGO_BRIEF, PARES, { ...PLANTILLAS.textos, sello: { tipografia: 'texto', caja: 'tratamiento', espaciado: 'tratamiento' } })],
    ['textos del nombre del sello', claveGlifos(LOGO_BRIEF, PARES, { ...PLANTILLAS.textos, sello_nombre: { tipografia: 'titular', caja: 'mayusculas', espaciado: 'normal' } })],
  ]
  for (const [campo, clave] of otros) assert.notEqual(clave, base, campo)
  assert.equal(new Set([base, ...otros.map(([, c]) => c)]).size, otros.length + 1, 'las 7 claves son distintas entre sí')
  assert.equal(claveGlifos({ ...LOGO_BRIEF }, { ...PARES }), base, 'la misma entrada da la misma clave')
  assert.equal(claveGlifos({ ...LOGO_BRIEF, subject: 'otro objeto', style: 'otro estilo' }, PARES), base, 'lo que no cambia los textos no cambia la clave')
})

// ─── Quién puede armar ──────────────────────────────────────────────────────

test('it cannot assemble without a proposal or without a chosen symbol, and then it fetches nothing', async () => {
  const { fn, calls } = fakeWorker()
  const store = nuevoStore(fn)
  assert.equal(store.getSnapshot().puedeArmar, false)
  assert.equal(store.getSnapshot().motivoArmar, 'sin-propuesta')
  await store.armar(turnstile().get, PARES)
  store.restaurar(saved({ elegida: null }))
  assert.equal(store.getSnapshot().motivoArmar, 'sin-eleccion')
  const t = turnstile()
  await store.armar(t.get, PARES)
  assert.equal(calls.length, 0)
  assert.equal(t.usos(), 0, 'sin Turnstile gastado')
  assert.equal(store.getSnapshot().nombre.status, 'idle')
})

test('with a chosen symbol and a live token it can; with an expired one it cannot, and asking fetches nothing', async () => {
  const { fn, calls } = fakeWorker()
  const vigente = nuevoStore(fn, { ahora: EXPIRA - 1 })
  vigente.restaurar(saved())
  assert.equal(vigente.getSnapshot().puedeArmar, true)
  assert.equal(vigente.getSnapshot().motivoArmar, null)
  const vencido = nuevoStore(fn, { ahora: EXPIRA })
  vencido.restaurar(saved())
  assert.equal(vencido.getSnapshot().puedeArmar, false)
  assert.equal(vencido.getSnapshot().motivoArmar, 'token-vencido')
  await vencido.armar(turnstile().get, PARES)
  assert.equal(calls.length, 0)
})

// ─── Armar ──────────────────────────────────────────────────────────────────

test('assembling sends the brief, the token, the pairs and a fresh Turnstile token, and ends ready with the glyphs and the quota', async () => {
  const { fn, calls } = fakeWorker()
  const store = nuevoStore(fn)
  store.restaurar(saved())
  const estados: string[] = []
  store.subscribe(() => estados.push(store.getSnapshot().nombre.status))
  const pedido = store.armar(turnstile().get, PARES)
  assert.equal(store.getSnapshot().nombre.status, 'loading')
  assert.equal(store.getSnapshot().motivoArmar, 'cargando')
  await pedido
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'http://ai.test/logo-nombre')
  assert.deepEqual(calls[0].body, {
    clientId: CLIENTE,
    turnstileToken: 'turnstile-1',
    logo: LOGO_BRIEF,
    logo_token: TOKEN,
    par_titular: 2,
    par_texto: 33,
  })
  const s = store.getSnapshot()
  assert.equal(s.nombre.status, 'ready')
  assert.deepEqual(s.cupoNombre, { remaining: 4, resetAt: '2026-12-01T09:00:00Z' })
  assert.deepEqual(s.guardado?.glifos, conGlifos())
  assert.equal(s.glifos, 'vigentes')
  assert.deepEqual(s.guardado?.elegida, ELEGIDA, 'lo elegido no se toca')
  assert.equal(s.cupo, null, 'el cupo de logos tampoco: es otro')
  assert.deepEqual(estados, ['loading', 'ready'])
})

test('assembling twice with the same name, tagline and pairs asks once: the second time is 0 requests and 0 Turnstile tokens', async () => {
  const { fn, calls } = fakeWorker()
  const store = nuevoStore(fn)
  store.restaurar(saved())
  const t = turnstile()
  await store.armar(t.get, PARES)
  await store.armar(t.get, PARES)
  await store.armar(t.get, { ...PARES })
  assert.equal(calls.length, 1, 'un solo pedido')
  assert.equal(t.usos(), 1, 'ni un Turnstile más')
  assert.equal(store.getSnapshot().nombre.status, 'ready')
  assert.equal(store.getSnapshot().glifos, 'vigentes')
})

test('a project opened with its glyphs does not ask for them again either', async () => {
  const { fn, calls } = fakeWorker()
  const store = nuevoStore(fn)
  store.restaurar(saved({ glifos: conGlifos() }))
  const t = turnstile()
  await store.armar(t.get, PARES)
  assert.equal(calls.length, 0)
  assert.equal(t.usos(), 0)
})

test('another pair, another tagline, another name or another treatment is another request, and the new glyphs replace the old ones', async () => {
  const { fn, calls } = fakeWorker()
  const store = nuevoStore(fn)
  store.restaurar(saved())
  await store.armar(turnstile().get, PARES)
  await store.armar(turnstile().get, { ...PARES, titular: 3 })
  assert.equal(calls.length, 2, 'otro par de titular')
  assert.equal(calls[1].body.par_titular, 3)
  assert.equal(store.getSnapshot().guardado?.glifos?.clave, claveGlifos(LOGO_BRIEF, { ...PARES, titular: 3 }))
  await store.armar(turnstile().get, { ...PARES, texto: 34 })
  assert.equal(calls.length, 3, 'otro par de texto')
  // the brief is signed: another name or tagline is another proposal, restored with the glyphs of the previous one
  const cambios: Partial<typeof LOGO_BRIEF>[] = [{ brand_name: 'Otro' }, { tagline: 'Otra frase' }, { texto_sello: 'OTRO' }, { tratamiento_texto: 'mayusculas-amplio' }]
  for (const [i, otro] of cambios.entries()) {
    store.restaurar(saved({ brief: { ...LOGO_BRIEF, ...otro }, glifos: conGlifos() }))
    assert.equal(store.getSnapshot().glifos, 'desactualizados', JSON.stringify(otro))
    await store.armar(turnstile().get, PARES)
    assert.equal(calls.length, 4 + i, JSON.stringify(otro))
  }
})

test('a second assemble while one is running is ignored', async () => {
  const pendientes: ((r: Response) => void)[] = []
  const { fn, calls } = fakeWorker(() => new Promise<Response>((resolve) => pendientes.push(resolve)))
  const store = nuevoStore(fn)
  store.restaurar(saved())
  const t = turnstile()
  const primero = store.armar(t.get, PARES)
  await new Promise((resolve) => setImmediate(resolve))
  const segundo = store.armar(t.get, PARES)
  await new Promise((resolve) => setImmediate(resolve))
  for (const soltar of pendientes) soltar(respond(200, NOMBRE_OK))
  await Promise.all([primero, segundo])
  assert.equal(calls.length, 1)
  assert.equal(t.usos(), 1)
})

// ─── Las 8 variantes, sin pedir nada ────────────────────────────────────────

test('the 8 variants come out of armarLogo with the glyphs, open in the editor, and 5 palettes cost 0 more requests', async () => {
  const { fn, calls } = fakeWorker()
  const store = nuevoStore(fn)
  store.restaurar(saved())
  await store.armar(turnstile().get, PARES)
  assert.equal(calls.length, 1)
  const colores = new Set<string>()
  for (const paleta of PALETAS) {
    const a = store.armado(paleta)
    assert.ok(a)
    assert.deepEqual(Object.keys(a.variantes).sort(), [...VARIANTES].sort())
    const color = masOscuro(paleta).toLowerCase()
    assert.equal(a.color, color)
    colores.add(a.color)
    for (const v of VARIANTES) assert.deepEqual(svgEditable(a.variantes[v].svg, { fill: color, topeNodos: 330 }), [], `${v} con la paleta ${paleta[0]}`)
  }
  assert.equal(colores.size, 5, 'cada paleta da su color: se rearmó de verdad')
  assert.equal(calls.length, 1, 'cero pedidos nuevos al cambiar la paleta')
})

test('the seal of the assembled logo reads the NAME first (top arc) and the seal text after it (bottom arc)', async () => {
  const store = nuevoStore(fakeWorker().fn)
  store.restaurar(saved())
  await store.armar(turnstile().get, PARES)
  const sello = store.armado(PALETAS[0])!.variantes.sello.svg
  const letras = [...sello.matchAll(/data-ah-glifo="([^"]*)"/g)].map((m) => m[1]).join('')
  const sinEspacios = (t: string) => t.replaceAll(' ', '')
  assert.notEqual(GLIFOS.sello_nombre.texto, GLIFOS.sello.texto, 'el test necesita dos textos distintos')
  assert.equal(letras, sinEspacios(GLIFOS.sello_nombre.texto) + sinEspacios(GLIFOS.sello.texto))
})

test('the downloads are the 8 variants, each a file named after the brand, in the palette color, and they open in the editor', async () => {
  const store = nuevoStore(fakeWorker().fn)
  store.restaurar(saved())
  await store.armar(turnstile().get, PARES)
  const paleta = PALETAS[2]
  const color = masOscuro(paleta).toLowerCase()
  const archivos = store.descargas(paleta)
  assert.equal(archivos.length, 8)
  assert.deepEqual(archivos.map((a) => a.variante), [...VARIANTES])
  assert.deepEqual(archivos.map((a) => a.nombre), VARIANTES.map((v) => `faro-${v}.svg`))
  assert.equal(new Set(archivos.map((a) => a.nombre)).size, 8)
  for (const a of archivos) {
    assert.equal(a.tipo, 'image/svg+xml')
    assert.deepEqual(svgEditable(a.svg, { fill: color, topeNodos: 330 }), [], a.nombre)
    assert.ok(a.svg.includes(`fill="${color}"`), a.nombre)
  }
  const otra = store.descargas(PALETAS[4])
  assert.notEqual(otra[0].svg, archivos[0].svg, 'otra paleta, otro archivo')
})

test('the file names of the variants: brand name without accents or symbols, then the variant', () => {
  assert.equal(nombreVariante('Faro', 'horizontal-tagline'), 'faro-horizontal-tagline.svg')
  assert.equal(nombreVariante('Ñandú & Co.', 'isotipo-16'), 'nandu-co-isotipo-16.svg')
  assert.equal(nombreVariante('  --  ', 'sello'), 'logo-sello.svg')
  assert.equal(nombreVariante('../../etc/passwd', 'vertical'), 'etc-passwd-vertical.svg')
})

test('without glyphs there is no assembled logo and no 8 downloads: the symbol alone keeps working', async () => {
  const store = nuevoStore(fakeWorker().fn)
  store.restaurar(saved())
  assert.equal(store.getSnapshot().glifos, 'ninguno')
  assert.equal(store.armado(PALETAS[0]), null)
  assert.deepEqual(store.descargas(PALETAS[0]), [])
  assert.ok(store.vista(PALETAS[0]), 'el símbolo se recolorea igual')
  assert.ok(store.descarga(PALETAS[0]), 'y se descarga igual')
})

test('a project opened with its glyphs assembles the logo with no request and a live-or-expired token alike', async () => {
  const { fn, calls } = fakeWorker()
  const store = nuevoStore(fn, { ahora: EXPIRA + 1 })
  store.restaurar(saved({ glifos: conGlifos() }))
  assert.equal(store.getSnapshot().motivo, 'token-vencido')
  assert.equal(store.getSnapshot().motivoArmar, null, 'ya tiene los glifos de este nombre, tagline y par: armar no hace falta ni pide')
  assert.equal(store.descargas(PALETAS[1]).length, 8)
  assert.equal(calls.length, 0)
})

// ─── Si cambia la tipografía del tablero ────────────────────────────────────

test('when the board changes the pair the glyphs are out of date: not shown as current, until they are asked again', async () => {
  const { fn, calls } = fakeWorker()
  const store = nuevoStore(fn)
  store.restaurar(saved())
  await store.armar(turnstile().get, PARES)
  assert.ok(store.armado(PALETAS[0]))
  store.fijarPares({ titular: 3, texto: 33 })
  assert.equal(store.getSnapshot().glifos, 'desactualizados')
  assert.equal(store.armado(PALETAS[0]), null, 'no se muestra como vigente')
  assert.deepEqual(store.descargas(PALETAS[0]), [])
  assert.ok(store.descarga(PALETAS[0]), 'el símbolo suelto sigue')
  store.fijarPares({ titular: 2, texto: 34 })
  assert.equal(store.getSnapshot().glifos, 'desactualizados', 'también si cambia el par del texto')
  store.fijarPares(PARES)
  assert.equal(store.getSnapshot().glifos, 'vigentes', 'si el tablero vuelve a la tipografía de antes, vuelven a servir')
  assert.ok(store.armado(PALETAS[0]))
  store.fijarPares({ titular: 3, texto: 33 })
  await store.armar(turnstile().get, { titular: 3, texto: 33 })
  assert.equal(calls.length, 2)
  assert.equal(store.getSnapshot().glifos, 'vigentes')
})

// ─── Errores: ninguno rompe el resto ────────────────────────────────────────

test('each failure of /logo-nombre lands in its state with its own quota, and the glyphs, the symbol and the options are untouched', async () => {
  const casos: [Response, (s: LogoSnapshot) => void][] = [
    [falla('quota_exceeded', 429, { remaining: 0, resetAt: '2026-12-01T09:00:00Z' }), (s) => {
      assert.deepEqual(s.nombre, { status: 'sin-intentos', reason: 'propios', resetAt: '2026-12-01T09:00:00Z' })
      assert.deepEqual(s.cupoNombre, { remaining: 0, resetAt: '2026-12-01T09:00:00Z' })
    }],
    [falla('global_limit', 429, { remaining: 0, resetAt: null }), (s) => assert.deepEqual(s.nombre, { status: 'sin-intentos', reason: 'global', resetAt: null })],
    [falla('ai_invalid_output', 502, { remaining: 5, resetAt: null }), (s) => assert.deepEqual(s.nombre, { status: 'error', code: 'ai_invalid_output' })],
    [falla('ai_unavailable', 503), (s) => assert.deepEqual(s.nombre, { status: 'error', code: 'ai_unavailable' })],
    [falla('captcha_failed', 403), (s) => assert.deepEqual(s.nombre, { status: 'error', code: 'captcha_failed' })],
    [falla('missing_config', 500), (s) => assert.deepEqual(s.nombre, { status: 'error', code: 'missing_config' })],
    [respond(200, { ...NOMBRE_OK, tagline: null }), (s) => assert.deepEqual(s.nombre, { status: 'error', code: 'bad_response' })],
  ]
  for (const [respuesta, esperar] of casos) {
    const store = nuevoStore(fakeWorker(respuesta).fn)
    store.restaurar(saved({ ofrecidas: [ELEGIDA.dhash] }))
    const antes = store.getSnapshot()
    await store.armar(turnstile().get, PARES)
    const s = store.getSnapshot()
    esperar(s)
    assert.equal(s.guardado?.glifos, null, 'sin glifos nuevos')
    assert.deepEqual(s.guardado?.elegida, ELEGIDA)
    assert.equal(s.glifos, 'ninguno')
    assert.equal(s.estado.status, antes.estado.status, 'el estado de /logo no se movió')
    assert.ok(store.vista(PALETAS[0]) && store.descarga(PALETAS[0]), 'el símbolo se sigue viendo y descargando')
  }
})

test('a failed assemble keeps the glyphs it already had for the old pair, and a rejected token (403) cannot be tried again', async () => {
  const store = nuevoStore(fakeWorker(falla('ai_unavailable', 503)).fn)
  store.restaurar(saved({ glifos: conGlifos() }))
  await store.armar(turnstile().get, { ...PARES, titular: 3 })
  assert.equal(store.getSnapshot().nombre.status, 'error')
  assert.deepEqual(store.getSnapshot().guardado?.glifos, conGlifos(), 'los de antes quedan (desactualizados), no se pierden')
  assert.equal(store.getSnapshot().glifos, 'desactualizados')

  const { fn, calls } = fakeWorker(falla('logo_token_invalid', 403))
  const rechazado = nuevoStore(fn)
  rechazado.restaurar(saved())
  await rechazado.armar(turnstile().get, PARES)
  assert.deepEqual(rechazado.getSnapshot().nombre, { status: 'error', code: 'logo_token_invalid' })
  assert.equal(rechazado.getSnapshot().motivoArmar, 'token-vencido')
  assert.equal(rechazado.getSnapshot().motivo, 'token-vencido', 'el token es el mismo: tampoco se piden más opciones de /logo')
  await rechazado.armar(turnstile().get, PARES)
  assert.equal(calls.length, 1)
})

test('after the own quota is spent, assembling is refused with its reason, until its reset time, also in another project', async () => {
  const { fn, calls } = fakeWorker(falla('quota_exceeded', 429, { remaining: 0, resetAt: '2026-12-01T09:00:00Z' }))
  const store = nuevoStore(fn)
  store.restaurar(saved())
  await store.armar(turnstile().get, PARES)
  assert.equal(store.getSnapshot().motivoArmar, 'sin-intentos')
  await store.armar(turnstile().get, PARES)
  assert.equal(calls.length, 1)
})

test('Turnstile failing is captcha_failed (or network if the script did not load) and nothing is fetched', async () => {
  for (const [reason, code] of [['script', 'network'], ['challenge', 'captcha_failed']] as const) {
    const { fn, calls } = fakeWorker()
    const store = nuevoStore(fn)
    store.restaurar(saved())
    await store.armar(async () => {
      throw new TurnstileError(reason)
    }, PARES)
    assert.deepEqual(store.getSnapshot().nombre, { status: 'error', code })
    assert.equal(calls.length, 0)
  }
})

test('Worker off (D8): assembling ends in a network error without throwing, and the symbol and the saved logo stay as they were', async () => {
  const store = nuevoStore(fakeWorker(new TypeError('fetch failed')).fn)
  store.restaurar(saved())
  const antes = store.getSnapshot().guardado
  await store.armar(turnstile().get, PARES)
  assert.deepEqual(store.getSnapshot().nombre, { status: 'error', code: 'network' })
  assert.deepEqual(store.getSnapshot().guardado, antes)
  assert.ok(store.vista(PALETAS[0]) && store.descarga(PALETAS[0]))
  assert.equal(store.armado(PALETAS[0]), null)
})

test('without a configured Worker nothing is fetched at all', async () => {
  const { fn, calls } = fakeWorker()
  const store = nuevoStore(fn, { baseUrl: null })
  store.restaurar(saved())
  await store.armar(turnstile().get, PARES)
  assert.equal(calls.length, 0)
  assert.deepEqual(store.getSnapshot().nombre, { status: 'error', code: 'not_configured' })
})

test('a restore while an assemble runs drops the late answer: it belongs to a logo that is gone', async () => {
  const pendientes: ((r: Response) => void)[] = []
  const { fn } = fakeWorker(() => new Promise<Response>((resolve) => pendientes.push(resolve)))
  const store = nuevoStore(fn)
  store.restaurar(saved())
  const pedido = store.armar(turnstile().get, PARES)
  await new Promise((resolve) => setImmediate(resolve))
  store.restaurar(null)
  pendientes[0](respond(200, NOMBRE_OK))
  await pedido
  assert.equal(store.getSnapshot().guardado, null)
  assert.equal(store.getSnapshot().nombre.status, 'idle')
  assert.equal(store.getSnapshot().glifos, 'ninguno')
})

// ─── Lo que no se puede armar no se guarda ──────────────────────────────────

test('glyphs that do not assemble are not kept: an answer with a relative command is a bad_response, not a time bomb', async () => {
  const roto = { ...NOMBRE_OK, nombre: { ...GLIFOS.nombre, glifos: GLIFOS.nombre.glifos.map((g) => (g.d ? { ...g, d: g.d.replace(/^M/, 'm') } : g)) } }
  const store = nuevoStore(fakeWorker(respond(200, roto)).fn)
  store.restaurar(saved())
  await store.armar(turnstile().get, PARES)
  assert.deepEqual(store.getSnapshot().nombre, { status: 'error', code: 'bad_response' })
  assert.equal(store.getSnapshot().guardado?.glifos, null)
})

test('restoring glyphs that do not assemble drops only them: the rest of the logo stays', () => {
  const roto = conGlifos()
  const malos = { ...roto, nombre: { ...roto.nombre, glifos: roto.nombre.glifos.map((g) => (g.d ? { ...g, d: g.d.replace(/^M/, 'm') } : g)) } }
  const store = nuevoStore(fakeWorker().fn)
  store.restaurar(saved({ glifos: malos }))
  const s = store.getSnapshot()
  assert.equal(s.guardado?.glifos, null)
  assert.deepEqual(s.guardado?.elegida, ELEGIDA)
  assert.equal(s.guardado?.token, TOKEN)
  assert.equal(s.glifos, 'ninguno')
})

test('restoring a logo whose chosen symbol is gone leaves the glyphs, and no assembled logo without a symbol', () => {
  const store = nuevoStore(fakeWorker().fn)
  store.restaurar(saved({ elegida: null, glifos: conGlifos() }))
  assert.equal(store.armado(PALETAS[0]), null)
  assert.deepEqual(store.descargas(PALETAS[0]), [])
  assert.equal(store.getSnapshot().motivoArmar, 'sin-eleccion')
})

// ─── Qué pares dibujan el logo ──────────────────────────────────────────────

test('the pairs of the logo are the board fonts the visitor picked; without them, the pair the AI proposed; with neither, none', () => {
  const ai = { pair_id: 62 } as Parameters<typeof paresDeTablero>[1]
  assert.deepEqual(paresDeTablero({ display: 2, text: 33 }, ai), { titular: 2, texto: 33 }, 'la titular de un par y el texto de otro')
  assert.deepEqual(paresDeTablero({ display: 2, text: 33 }, null), { titular: 2, texto: 33 })
  assert.deepEqual(paresDeTablero(null, ai), { titular: 62, texto: 62 }, 'sin elección propia, el par de la propuesta')
  assert.equal(paresDeTablero(null, null), null)
})

test('assembling that asks nothing still tells the listeners when the board pairs it was given change what is current', async () => {
  const store = nuevoStore(fakeWorker().fn, { ahora: EXPIRA + 1 }) // token vencido: no puede pedir, pero los glifos que tiene sirven
  store.restaurar(saved({ glifos: conGlifos() }))
  store.fijarPares(PARES)
  assert.equal(store.getSnapshot().glifos, 'vigentes')
  const vistos: string[] = []
  store.subscribe(() => vistos.push(store.getSnapshot().glifos))
  await store.armar(turnstile().get, { ...PARES, titular: 3 })
  assert.deepEqual(vistos, ['desactualizados'], 'quien escucha se entera aunque no se haya pedido nada')
  assert.equal(store.getSnapshot().motivoArmar, 'token-vencido')
})
