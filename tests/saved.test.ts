import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { DEFAULT_TYPE_STYLE } from '../src/lib/typography.ts'
import {
  contentOf,
  duplicateBoard,
  makeRecord,
  guardarTablero,
  SAVED_VERSION,
  readBoards,
  readRecord,
  removeBoard,
  renameBoard,
  signature,
  STORAGE_KEY,
  upsert,
  writeBoards,
  type BoardContent,
  type KeyValue,
  type SavedLogo,
} from '../src/lib/saved.ts'
import { photo, L, P, opcionReal, LOGO_BRIEF, contornosReales } from './helpers.ts'

const content = (over: Partial<BoardContent> = {}): BoardContent => ({
  title: 'Riviera',
  template: 'collage',
  format: 'vertical',
  include: { palette: true, type: true, keywords: false, notes: true },
  notes: 'Notas a mano',
  pairOffset: 2,
  fonts: { display: 6, text: 1 },
  typeStyle: { weight: 700, leading: 1.6, tracking: 0.05, uppercase: true },
  palette: null,
  concept: ['lujo', 'surf'],
  photos: [
    { photo: photo('a', L), tag: 'lujo' },
    { photo: photo('b', P), tag: 'surf' },
    { photo: photo('c', L), tag: 'lujo' },
  ],
  paletteOrigin: 'fotos',
  aiPalette: null,
  ai: null,
  divergenceDismissal: null,
  logo: null,
  extras: {},
  ...over,
})

class Memory implements KeyValue {
  data = new Map<string, string>()
  getItem(k: string) {
    return this.data.get(k) ?? null
  }
  setItem(k: string, v: string) {
    this.data.set(k, v)
  }
}

test('save → reload → open gives back the same board', () => {
  const store = new Memory()
  const record = makeRecord(content(), 'id1', 1000)
  assert.equal(writeBoards(store, upsert([], record)), 'ok')
  const [back] = readBoards(store)
  assert.deepEqual(back, record)
  assert.equal(signature(contentOf(back)), signature(content()), 'no unsaved changes right after opening')
})

test('the signature changes with any edit, not with the save time', () => {
  const base = signature(content())
  assert.notEqual(signature(content({ title: 'Otro' })), base)
  assert.notEqual(signature(content({ typeStyle: { ...DEFAULT_TYPE_STYLE } })), base)
  assert.notEqual(signature(content({ photos: [...content().photos].reverse() })), base)
  assert.equal(signature(contentOf(makeRecord(content(), 'x', 1))), signature(contentOf(makeRecord(content(), 'y', 2))))
})

test('older records are migrated: missing fields get their defaults', () => {
  const old = { id: 'old', title: 'Antiguo', template: 'grilla', photos: [{ photo: photo('a'), tag: 'mar' }], pairOffset: 1 }
  const r = readRecord(old)!
  assert.equal(r.version, 5)
  assert.equal(r.format, 'horizontal')
  assert.deepEqual(r.include, { palette: true, type: true, keywords: true, notes: false })
  assert.equal(r.fonts, null)
  assert.deepEqual(r.typeStyle, DEFAULT_TYPE_STYLE)
  assert.deepEqual(r.concept, [])
  assert.equal(r.template, 'grilla')
})

test('broken data never breaks the list', () => {
  const store = new Memory()
  store.setItem(STORAGE_KEY, '{not json')
  assert.deepEqual(readBoards(store), [])
  store.setItem(STORAGE_KEY, JSON.stringify({ a: 1 }))
  assert.deepEqual(readBoards(store), [])
  const good = makeRecord(content(), 'ok', 5)
  const noPhotos = { ...good, id: 'np', photos: [] }
  const badPhoto = { ...good, id: 'bp', photos: [{ photo: { id: 'x' }, tag: 't' }] }
  store.setItem(STORAGE_KEY, JSON.stringify([null, 'x', noPhotos, badPhoto, good]))
  assert.deepEqual(readBoards(store).map((r) => r.id), ['ok'])
  assert.deepEqual(readBoards(null), [])
})

test('unknown values fall back instead of leaking in', () => {
  const r = readRecord({ ...makeRecord(content(), 'z', 1), template: 'mosaico', format: 'cuadrado', fonts: { display: 'x' } })!
  assert.equal(r.template, 'editorial')
  assert.equal(r.format, 'horizontal')
  assert.equal(r.fonts, null)
})

test('the photos keep their order and their credits', () => {
  const r = readRecord(JSON.parse(JSON.stringify(makeRecord(content(), 'c', 1))))!
  assert.deepEqual(r.photos.map((p) => p.photo.id), ['unsplash:a', 'unsplash:b', 'unsplash:c'])
  assert.equal(r.photos[1].photo.author.name, 'author-b')
  assert.match(r.photos[1].photo.author.profileUrl, /unsplash\.com/)
})

test('most recent first; save again replaces in place', () => {
  let list = upsert([], makeRecord(content({ title: 'A' }), 'a', 1))
  list = upsert(list, makeRecord(content({ title: 'B' }), 'b', 2))
  list = upsert(list, makeRecord(content({ title: 'A2' }), 'a', 3))
  assert.deepEqual(list.map((r) => r.title), ['A2', 'B'])
  const store = new Memory()
  writeBoards(store, [...list].reverse())
  assert.deepEqual(readBoards(store).map((r) => r.id), ['a', 'b'])
})

test('duplicate, rename and remove', () => {
  let list = [makeRecord(content(), 'a', 1)]
  list = duplicateBoard(list, 'a', 'b', 9)
  assert.deepEqual(list.map((r) => [r.id, r.title]), [['b', 'Riviera (copia)'], ['a', 'Riviera']])
  assert.deepEqual(list[0].photos, list[1].photos)
  list = renameBoard(list, 'b', '  Costa  ')
  assert.equal(list[0].title, 'Costa')
  assert.equal(renameBoard(list, 'b', '   ')[0].title, 'Costa', 'an empty name is ignored')
  list = removeBoard(list, 'a')
  assert.deepEqual(list.map((r) => r.id), ['b'])
})

test('a full or blocked storage is reported, not thrown', () => {
  const full: KeyValue = {
    getItem: () => null,
    setItem: () => {
      throw Object.assign(new Error('full'), { name: 'QuotaExceededError' })
    },
  }
  const blocked: KeyValue = {
    getItem: () => null,
    setItem: () => {
      throw new Error('SecurityError')
    },
  }
  const list = [makeRecord(content(), 'a', 1)]
  assert.equal(writeBoards(full, list), 'full')
  assert.equal(writeBoards(blocked, list), 'unavailable')
  assert.equal(writeBoards(null, list), 'unavailable')
})

// ─── v3: campos de la IA y campos desconocidos (N9, D22, D23) ────────────────

const brandbook = {
  mood: 'urbano' as const,
  pair_id: 7,
  palette_id: 'after-hours',
  concepts: ['frase uno', 'frase dos'],
  search_queries: ['night street'],
  applications: ['web'],
  rationale: 'porque sí',
}

const aiEdit = {
  colors: [
    { hex: '#090909', locked: false, role: 'fondo' as const, photoId: null },
    { hex: '#F1F0E8', locked: false, role: 'texto' as const, photoId: null },
    { hex: '#C7FF3D', locked: false, role: 'acento' as const, photoId: null },
  ],
  basis: 'unsplash:a|unsplash:b',
}

test('a v2 record opens the same: an edited palette is «manual», none is «fotos»', () => {
  const v2 = { ...makeRecord(content(), 'v2', 1), version: 2 } as Record<string, unknown>
  delete v2.paletteOrigin
  delete v2.aiPalette
  delete v2.ai
  delete v2.divergenceDismissal
  delete v2.extras
  const sinPaleta = readRecord(v2)!
  assert.equal(sinPaleta.paletteOrigin, 'fotos')
  assert.equal(sinPaleta.aiPalette, null)
  assert.equal(sinPaleta.ai, null)
  assert.equal(sinPaleta.divergenceDismissal, null)
  assert.deepEqual(sinPaleta.extras, {})
  const conPaleta = readRecord({ ...v2, palette: aiEdit })!
  assert.equal(conPaleta.paletteOrigin, 'manual')
})

test('a v1 record opens as «fotos»', () => {
  const v1 = { version: 1, id: 'v1', title: 'Viejo', template: 'collage', photos: [{ photo: photo('a', L), tag: 'mar' }] }
  const r = readRecord(v1)!
  assert.equal(r.paletteOrigin, 'fotos')
  assert.equal(r.ai, null)
})

test('a v3 round trip keeps every AI field', () => {
  const store = new Memory()
  const c = content({
    palette: aiEdit,
    paletteOrigin: 'ia',
    aiPalette: aiEdit,
    ai: brandbook,
    divergenceDismissal: { d: 52.5, photoIds: ['unsplash:a', 'unsplash:b'] },
  })
  writeBoards(store, [makeRecord(c, 'ia1', 7)])
  const [back] = readBoards(store)
  assert.equal(back.paletteOrigin, 'ia')
  assert.deepEqual(back.aiPalette, aiEdit)
  assert.deepEqual(back.ai, brandbook)
  assert.deepEqual(back.divergenceDismissal, { d: 52.5, photoIds: ['unsplash:a', 'unsplash:b'] })
  assert.equal(signature(contentOf(back)), signature(c), 'reabrir no marca cambios sin guardar')
})

test('a corrupt ai or aiPalette is dropped as a field and the board opens anyway', () => {
  const good = makeRecord(content({ ai: brandbook, aiPalette: aiEdit }), 'x', 1)
  const badAi = readRecord({ ...good, ai: { mood: 'urbano', pair_id: 'siete' } })!
  assert.equal(badAi.ai, null)
  assert.equal(readRecord({ ...good, ai: { ...brandbook, concepts: [] } })!.ai, null)
  assert.equal(readRecord({ ...good, ai: { ...brandbook, mood: 'festivo' } })!.ai, null)
  const badPalette = readRecord({ ...good, aiPalette: { colors: [{ hex: 'nope' }], basis: 'x' } })!
  assert.equal(badPalette.aiPalette, null)
  assert.equal(badPalette.title, 'Riviera', 'el tablero se abre igual')
  assert.equal(readRecord({ ...good, divergenceDismissal: { d: 'mucho', photoIds: ['a'] } })!.divergenceDismissal, null)
  assert.equal(readRecord({ ...good, divergenceDismissal: { d: 50, photoIds: [7] } })!.divergenceDismissal, null)
})

test('an «ia» origin without an active palette falls back to «fotos»', () => {
  const r = readRecord({ ...makeRecord(content({ paletteOrigin: 'ia', aiPalette: aiEdit, ai: brandbook }), 'x', 1), palette: null })!
  assert.equal(r.paletteOrigin, 'fotos')
  assert.deepEqual(r.aiPalette, aiEdit, 'la paleta de la IA guardada queda')
})

test('the signature changes with the palette origin and with the brandbook', () => {
  const base = signature(content({ palette: aiEdit, paletteOrigin: 'manual' }))
  assert.notEqual(signature(content({ palette: aiEdit, paletteOrigin: 'ia' })), base)
  assert.notEqual(signature(content({ palette: aiEdit, paletteOrigin: 'manual', ai: brandbook })), base)
})

test('fields this version does not know survive a save, flat in storage (N9)', () => {
  const store = new Memory()
  // lo que guardaría una versión futura: un campo que esta versión no conoce
  const futureRaw = { ...JSON.parse(JSON.stringify(makeRecord(content(), 'fut', 3))), logo_v5: { simbolo: 'rayo' }, version: 4 }
  delete futureRaw.extras
  store.setItem(STORAGE_KEY, JSON.stringify([futureRaw]))
  const [opened] = readBoards(store)
  assert.deepEqual(opened.extras, { logo_v5: { simbolo: 'rayo' } })
  // esta versión lo guarda de nuevo: el campo vuelve plano, donde la versión nueva lo busca
  const again = new Memory()
  writeBoards(again, [opened])
  const raw = JSON.parse(again.getItem(STORAGE_KEY)!)[0]
  assert.deepEqual(raw.logo_v5, { simbolo: 'rayo' })
  assert.ok(!('extras' in raw), 'extras no queda anidado en el storage')
  assert.equal(raw.version, 5, 'los campos conocidos son los de esta versión')
})

test('a known field never loses against an extras collision', () => {
  const store = new Memory()
  writeBoards(store, [makeRecord(content({ extras: { title: 'intruso', libre: 1 } }), 'x', 1)])
  const raw = JSON.parse(store.getItem(STORAGE_KEY)!)[0]
  assert.equal(raw.title, 'Riviera')
  assert.equal(raw.libre, 1)
})

// ─── v4: el logo (W6 paso 12, D-B) y la migración desde v3 ────────────────────

/** Lo que guardó el código v3 sin tocar (web e48a5b1) con la propuesta real de W3a: ver tests/fixtures/saved_v3.json. */
const V3_REAL: Record<string, unknown>[] = JSON.parse(readFileSync(new URL('./fixtures/saved_v3.json', import.meta.url), 'utf8'))

const guardado: SavedLogo = {
  brief: LOGO_BRIEF,
  token: 'v1.1893456000000.firma',
  elegida: opcionReal(0),
  ofrecidas: [opcionReal(0).dhash, opcionReal(1).dhash, opcionReal(2).dhash],
  glifos: null,
}

test('the v3 fixture is really v3: two records, version 3, no logo field', () => {
  assert.equal(V3_REAL.length, 2)
  for (const r of V3_REAL) {
    assert.equal(r.version, 3)
    assert.ok(!('logo' in r), 'un registro v3 no tiene logo')
  }
})

test('the saved format is v5', () => {
  assert.equal(SAVED_VERSION, 5)
})

test('a real v3 project opens the same, now as v5 with no logo', () => {
  const store = new Memory()
  store.setItem(STORAGE_KEY, JSON.stringify(V3_REAL))
  const boards = readBoards(store)
  assert.equal(boards.length, 2, 'los dos proyectos abren')
  for (const b of boards) {
    assert.equal(b.version, 5)
    assert.equal(b.logo, null, 'un proyecto v3 no tiene logo')
  }
  const rawIa = V3_REAL.find((r) => r.id === 'v3-con-ia')!
  const ia = boards.find((b) => b.id === 'v3-con-ia')!
  assert.deepEqual(ia.ai, rawIa.ai, 'la propuesta real de W3a queda entera')
  assert.equal(ia.paletteOrigin, 'ia')
  assert.deepEqual(ia.fonts, { display: 43, text: 43 })
  assert.equal(ia.aiPalette?.colors.length, 5)
  assert.equal(ia.photos.length, 3)
  assert.equal(ia.title, 'Vinos naturales')
  const clasico = boards.find((b) => b.id === 'v3-clasico')!
  assert.equal(clasico.ai, null)
  assert.equal(clasico.paletteOrigin, 'fotos')
  assert.equal(clasico.template, 'collage')
})

test('saving a migrated v3 project writes v5 and loses nothing', () => {
  const store = new Memory()
  store.setItem(STORAGE_KEY, JSON.stringify(V3_REAL))
  writeBoards(store, readBoards(store))
  const raw = JSON.parse(store.getItem(STORAGE_KEY)!) as Record<string, unknown>[]
  assert.deepEqual(raw.map((r) => r.version), [5, 5])
  assert.ok(raw.every((r) => 'logo' in r && r.logo === null), 'el campo queda escrito, vacío')
  const ia = raw.find((r) => r.id === 'v3-con-ia')!
  assert.deepEqual(ia.ai, V3_REAL.find((r) => r.id === 'v3-con-ia')!.ai)
})

test('a v4 round trip keeps the logo whole (brief, token, the chosen option and the offered fingerprints)', () => {
  const store = new Memory()
  const c = content({ logo: guardado })
  writeBoards(store, [makeRecord(c, 'l1', 5)])
  const [back] = readBoards(store)
  assert.deepEqual(back.logo, guardado)
  assert.equal(signature(contentOf(back)), signature(c), 'reabrir no marca cambios sin guardar')
})

test('a logo asked for but not chosen yet is valid, and the other options are not stored', () => {
  const sinElegir = { ...guardado, elegida: null }
  const [back] = readBoards(
    (() => {
      const s = new Memory()
      writeBoards(s, [makeRecord(content({ logo: sinElegir }), 'l2', 5)])
      return s
    })(),
  )
  assert.deepEqual(back.logo, sinElegir)
  assert.equal(JSON.stringify(back.logo).includes(opcionReal(1).svg.slice(0, 80)), false, 'solo la elegida lleva SVG')
})

test('a corrupt logo is dropped as a field and the board opens anyway', () => {
  const good = makeRecord(content({ logo: guardado }), 'x', 1)
  const open = (logo: unknown) => readRecord({ ...good, logo })!
  assert.equal(open({ ...guardado, brief: { ...LOGO_BRIEF, stroke: 'thin' } }).logo, null, 'brief fuera del schema')
  assert.equal(open({ ...guardado, token: 12 }).logo, null, 'token que no es texto')
  assert.equal(open({ ...guardado, token: '' }).logo, null, 'token vacío')
  assert.equal(open('rayo').logo, null)
  assert.equal(open({ ...guardado, brief: { ...LOGO_BRIEF, brand_name: '' } }).title, 'Riviera', 'el tablero se abre igual')
  // lo que se rescata: un solo campo roto no tira el resto
  assert.equal(open({ ...guardado, elegida: { ...opcionReal(0), dhash: 'xyz' } }).logo?.elegida, null, 'una elegida rota pasa a ninguna')
  assert.equal(open({ ...guardado, elegida: { ...opcionReal(0), dhash: 'xyz' } }).logo?.token, guardado.token)
  assert.deepEqual(open({ ...guardado, ofrecidas: ['0123456789abcdef', 7] }).logo?.ofrecidas, [], 'ofrecidas rotas pasan a vacío')
})

test('the signature changes with the logo', () => {
  const base = signature(content())
  assert.notEqual(signature(content({ logo: guardado })), base)
  assert.notEqual(signature(content({ logo: { ...guardado, elegida: null } })), signature(content({ logo: guardado })))
})

test('a stored logo key from a newer version is not lost as an extra', () => {
  // `logo` es campo conocido desde v4: no debe terminar duplicado en extras
  const store = new Memory()
  writeBoards(store, [makeRecord(content({ logo: guardado }), 'k', 1)])
  const [back] = readBoards(store)
  assert.ok(!('logo' in back.extras))
})

// ─── v5: los glifos del logo completo (W6 paso 12c) y la migración desde v4 ───────────────

/** Lo que guardó el código v4 sin tocar (web b977ab9) con un logo elegido de L0: ver tests/fixtures/saved_v4.json. */
const V4_REAL: Record<string, unknown>[] = JSON.parse(readFileSync(new URL('./fixtures/saved_v4.json', import.meta.url), 'utf8'))
const GLIFOS = { clave: 'clave-de-prueba', ...contornosReales() }
const conGlifos: SavedLogo = { ...guardado, glifos: GLIFOS }

test('the v4 fixture is really v4: two records, version 4, a logo without a glifos field and one with no logo', () => {
  assert.equal(V4_REAL.length, 2)
  assert.deepEqual(V4_REAL.map((r) => r.version), [4, 4])
  const logo = V4_REAL.find((r) => r.id === 'v4-con-logo')!.logo as Record<string, unknown>
  assert.deepEqual(Object.keys(logo), ['brief', 'token', 'elegida', 'ofrecidas'])
  assert.equal(V4_REAL.find((r) => r.id === 'v4-sin-logo')!.logo, null)
})

test('a real v4 project opens the same, now as v5: the logo is whole and has no glyphs yet', () => {
  const store = new Memory()
  store.setItem(STORAGE_KEY, JSON.stringify(V4_REAL))
  const boards = readBoards(store)
  assert.equal(boards.length, 2)
  for (const b of boards) assert.equal(b.version, 5)
  const raw = V4_REAL.find((r) => r.id === 'v4-con-logo')!.logo as Record<string, unknown>
  const con = boards.find((b) => b.id === 'v4-con-logo')!
  assert.deepEqual(con.logo, { ...raw, glifos: null }, 'el logo de v4 queda entero, con glifos: null')
  assert.deepEqual(con.logo?.elegida, opcionReal(0))
  assert.equal(con.ai?.pair_id, (V4_REAL.find((r) => r.id === 'v4-con-logo')!.ai as { pair_id: number }).pair_id, 'y la propuesta también')
  assert.equal(boards.find((b) => b.id === 'v4-sin-logo')!.logo, null)
})

test('saving a migrated v4 project writes v5 with glifos null and loses nothing', () => {
  const store = new Memory()
  store.setItem(STORAGE_KEY, JSON.stringify(V4_REAL))
  writeBoards(store, readBoards(store))
  const raw = JSON.parse(store.getItem(STORAGE_KEY)!) as Record<string, unknown>[]
  assert.deepEqual(raw.map((r) => r.version), [5, 5])
  const logo = raw.find((r) => r.id === 'v4-con-logo')!.logo as Record<string, unknown>
  assert.equal(logo.glifos, null, 'el campo queda escrito, vacío')
  assert.deepEqual(logo.elegida, opcionReal(0))
})

test('a v5 round trip keeps the glyphs whole and reopening is not an unsaved change', () => {
  const store = new Memory()
  const c = content({ logo: conGlifos })
  writeBoards(store, [makeRecord(c, 'g1', 5)])
  const [back] = readBoards(store)
  assert.deepEqual(back.logo, conGlifos)
  assert.equal(signature(contentOf(back)), signature(c))
})

test('the glyphs are small: the three outlined texts of a project weigh under 100 KB', () => {
  const kb = JSON.stringify(GLIFOS).length / 1024
  assert.ok(kb < 100, `${kb.toFixed(1)} KB`)
})

test('corrupt glyphs are dropped as a field and the rest of the logo and the board stay', () => {
  const good = makeRecord(content({ logo: conGlifos }), 'x', 1)
  const open = (glifos: unknown) => readRecord({ ...good, logo: { ...conGlifos, glifos } })!
  assert.deepEqual(open(GLIFOS).logo?.glifos, GLIFOS)
  for (const [nombre, malo] of Object.entries({
    'sin clave': { ...GLIFOS, clave: undefined },
    'clave vacía': { ...GLIFOS, clave: '' },
    'sin tagline': { ...GLIFOS, tagline: undefined },
    'sin el nombre del sello (el v5 de antes de que el sello llevara el nombre)': { ...GLIFOS, sello_nombre: undefined },
    'el nombre del sello sin glifos': { ...GLIFOS, sello_nombre: { ...GLIFOS.sello_nombre, glifos: [] } },
    'nombre sin glifos': { ...GLIFOS, nombre: { ...GLIFOS.nombre, glifos: [] } },
    'sello con otra unidad': { ...GLIFOS, sello: { ...GLIFOS.sello, unidades_em: 2048 } },
    'un glifo con x que no es número': { ...GLIFOS, tagline: { ...GLIFOS.tagline, glifos: [{ texto: 'a', x: 'cero', avance: 1, d: 'M0 0Z' }] } },
    texto: 'rayo',
    nulo: null,
  })) {
    const r = open(malo)
    assert.equal(r.logo?.glifos, null, nombre)
    assert.deepEqual(r.logo?.elegida, opcionReal(0), `${nombre}: la elegida queda`)
    assert.equal(r.logo?.token, guardado.token, `${nombre}: el token queda`)
    assert.equal(r.title, 'Riviera', `${nombre}: el tablero abre`)
  }
})

test('the signature changes with the glyphs', () => {
  assert.notEqual(signature(content({ logo: conGlifos })), signature(content({ logo: guardado })))
  assert.notEqual(signature(content({ logo: conGlifos })), signature(content({ logo: { ...conGlifos, glifos: { ...GLIFOS, clave: 'otra' } } })))
})

// ─── Guardar con el almacenamiento lleno: el tablero no falla por los glifos (condición de Santino) ───────────

/** localStorage que se queda sin lugar cuando lo que se guarda lleva glifos (como uno casi lleno con un tablero grande). */
class SinLugarParaGlifos extends Memory {
  intentos = 0
  setItem(k: string, v: string) {
    this.intentos++
    if (v.includes('"glifos":{')) throw Object.assign(new Error('The quota has been exceeded.'), { name: 'QuotaExceededError' })
    super.setItem(k, v)
  }
}

test('with the storage full for glyphs the board is saved WITHOUT them and the result says so', () => {
  const store = new SinLugarParaGlifos()
  const otro = makeRecord(content({ title: 'Otro tablero', logo: guardado }), 'otro', 1)
  const nuevo = makeRecord(content({ logo: conGlifos }), 'nuevo', 2)
  const { result, list } = guardarTablero(store, [nuevo, otro], 'nuevo')
  assert.equal(result, 'ok-sin-glifos')
  assert.equal(store.intentos, 2, 'primero con glifos, después sin')
  assert.deepEqual(list.map((r) => r.id), ['nuevo', 'otro'])
  assert.equal(list[0].logo?.glifos, null, 'la lista que devuelve es la que quedó guardada')
  const [abre, abreOtro] = readBoards(store)
  assert.equal(abre.id, 'nuevo')
  assert.equal(abre.title, 'Riviera', 'el tablero se guardó')
  assert.deepEqual(abre.logo, { ...conGlifos, glifos: null }, 'con su logo (brief, token, elegida) y sin los glifos')
  assert.equal(abreOtro.title, 'Otro tablero')
})

test('only the board being saved loses its glyphs: the other saved boards keep theirs', () => {
  const store = new Memory()
  const viejo = makeRecord(content({ title: 'Viejo', logo: conGlifos }), 'viejo', 1)
  writeBoards(store, [viejo])
  // ahora el almacenamiento se llena para el valor que lleva DOS juegos de glifos
  const cuenta = (v: string) => v.split('"glifos":{').length - 1
  class Justo extends Memory {
    setItem(k: string, v: string) {
      if (cuenta(v) > 1) throw Object.assign(new Error('full'), { name: 'QuotaExceededError' })
      super.setItem(k, v)
    }
  }
  const justo = new Justo()
  justo.data = store.data
  const nuevo = makeRecord(content({ logo: conGlifos }), 'nuevo', 2)
  const { result } = guardarTablero(justo, [nuevo, viejo], 'nuevo')
  assert.equal(result, 'ok-sin-glifos')
  const boards = readBoards(justo)
  assert.equal(boards.find((b) => b.id === 'viejo')!.logo?.glifos?.clave, GLIFOS.clave, 'el viejo conserva los suyos')
  assert.equal(boards.find((b) => b.id === 'nuevo')!.logo?.glifos, null)
})

test('if it does not fit even without glyphs it is «full», as before; and without glyphs there is no retry', () => {
  class Lleno extends Memory {
    intentos = 0
    setItem(): void {
      this.intentos++
      throw Object.assign(new Error('full'), { name: 'QuotaExceededError' })
    }
  }
  const a = new Lleno()
  assert.equal(guardarTablero(a, [makeRecord(content({ logo: conGlifos }), 'a', 1)], 'a').result, 'full')
  assert.equal(a.intentos, 2, 'con glifos reintenta una vez, sin ellos')
  const b = new Lleno()
  assert.equal(guardarTablero(b, [makeRecord(content({ logo: guardado }), 'b', 1)], 'b').result, 'full')
  assert.equal(b.intentos, 1, 'sin glifos que sacar no hay reintento')
  const c = new Lleno()
  assert.equal(guardarTablero(c, [makeRecord(content(), 'c', 1)], 'c').result, 'full')
  assert.equal(c.intentos, 1)
})

test('a blocked storage is «unavailable» and is not retried; with room, the result is «ok» with the same list and one write', () => {
  class Bloqueado extends Memory {
    intentos = 0
    setItem(): void {
      this.intentos++
      throw Object.assign(new Error('blocked'), { name: 'SecurityError' })
    }
  }
  const x = new Bloqueado()
  assert.equal(guardarTablero(x, [makeRecord(content({ logo: conGlifos }), 'x', 1)], 'x').result, 'unavailable')
  assert.equal(x.intentos, 1)
  assert.equal(guardarTablero(null, [makeRecord(content(), 'n', 1)], 'n').result, 'unavailable')

  class Cuenta extends Memory {
    intentos = 0
    setItem(k: string, v: string) {
      this.intentos++
      super.setItem(k, v)
    }
  }
  const ok = new Cuenta()
  const lista = [makeRecord(content({ logo: conGlifos }), 'ok', 1)]
  const out = guardarTablero(ok, lista, 'ok')
  assert.equal(out.result, 'ok')
  assert.equal(out.list, lista)
  assert.equal(ok.intentos, 1)
  assert.equal(readBoards(ok)[0].logo?.glifos?.clave, GLIFOS.clave, 'con lugar, los glifos se guardan')
})
