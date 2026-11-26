// Tests for the brandbook validator, with the real schema. Run with «npm test».
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Validator } from '@cfworker/json-schema'
import { test } from 'node:test'
import { MOODS } from '../../src/data/moods.ts'
import { PALETTES } from '../../src/data/palettes.ts'
import { TYPE_PAIRS } from '../../src/data/typePairs.ts'
import { notEnglishReason, validateBrandbook } from '../src/validate.ts'
import { LOGO } from './support/logo.mjs'

const SCHEMA = JSON.parse(readFileSync(new URL('../../shared/ai/brandbook.schema.json', import.meta.url), 'utf8'))
const CATALOG = { pairs: TYPE_PAIRS, palettes: PALETTES }

const good = (extra = {}) => ({
  mood: 'urbano',
  pair_id: 12,
  palette_id: 'neon-y-asfalto',
  concepts: ['La noche empieza cuando cierra el taller', 'Ruido de calle, luz de sodio'],
  search_queries: ['neon alley at night', 'urban concrete texture'],
  applications: ['web', 'social', 'print'],
  rationale: 'El concepto pide una marca callejera y nocturna.',
  logo: LOGO,
  ...extra,
})

const check = (doc, catalog = CATALOG) => validateBrandbook(doc, catalog, SCHEMA)

function assertInvalid(doc, expected, catalog) {
  const { valid, errors } = check(doc, catalog)
  assert.equal(valid, false, `tenía que ser inválido: ${JSON.stringify(doc)}`)
  assert.ok(errors.some((e) => expected.test(e)), `se esperaba ${expected}, llegó: ${JSON.stringify(errors)}`)
}

const SKATERS = 'Marca de remeras y buzos de Mar del Plata hecha por skaters. Serigrafía propia, drops limitados, estética de fotocopia.'
const BODEGA = 'Bodega boutique en el Valle de Uco. Vinos de alta gama, producción chica, visitas solo con reserva.'
const FESTIVAL = 'Festival de música electrónica experimental en una fábrica abandonada de Rosario. Tres días, público artístico.'
const AMBOS = 'Viajes de Mar del Plata al Valle de Uco'

const NAMED_PASSES = [
  ['Mar del Plata beach skate', SKATERS],
  ['urban skate spot mar del plata', SKATERS.toUpperCase()],
  ['Mar del Plata calle', SKATERS], // calle is not on the list: telling it apart would need a dictionary
  ['Valle de Uco vineyard', BODEGA],
  ['Bodegon de Nandu bar', 'Bodegón de Ñandú'],
  ['Mar del Plata Valle de Uco wine', AMBOS],
  ['skate park mar del plata', 'skate park de mar del plata'],
  ['Mar  del\tPlata pier', 'Mar del\nPlata'],
  ['mar del plata, pier', 'Hecha en Mar, del Plata.'],
]
const NAMED_REJECTED = [
  ['mar del plata', SKATERS.toUpperCase(), 'del'], // the run is the whole query
  ['luz de la calle', 'Bar con luz de la calle', 'de, la'],
  ['Mar del Plata en la calle', SKATERS, 'del, en, la'],
  ['Mar del Plata de noche', SKATERS, 'de, del'],
  ['beach de noche', 'Bar abierto de noche', 'de'], // the run starts on the list
  ['La Boca street art', 'Bar en La Boca', 'la'], // same shape as "de noche"; Santino's decision
  ['vinos de noche', BODEGA, 'de'], // the run ends on the list
  ['luz en una noche', FESTIVAL, 'en, una'], // the run is all listed words
  ['mar del plata pier', 'Marmar del Platanos', 'del'], // whole words, not a substring
  ['Mar del Plata Valle de Uco', AMBOS, 'de, del'], // nothing left outside
  ['Mar del Plata beach', 'Bar de Mar y del Plata', 'del'], // not next to each other
  ['urban mar del plata', 'Bar de Tandil', 'del'],
]
// Really rejected in W2e (records in resultados_errores/w2e_humo and w2e_tokens), with their concept.
const W2E_QUERIES = ['Mar del Plata beach skate', 'Mar del Plata pier skate', 'urban skate spot mar del plata', 'Mar del Plata pier sunset', 'Mar del Plata pier graffiti']

test('a Spanish word inside a name the concept already has does not count', () => {
  for (const [query, concept] of NAMED_PASSES) assert.equal(notEnglishReason(query, concept), null, query)
  for (const query of W2E_QUERIES) assert.equal(notEnglishReason(query, SKATERS), null, query)
})

test('anything else is rejected with the same message as without a concept', () => {
  for (const [query, concept, words] of NAMED_REJECTED) {
    const expected = `contiene palabras del espanol: ${words}`
    assert.equal(notEnglishReason(query, concept), expected, query)
    assert.equal(notEnglishReason(query), expected, query)
  }
})

test('without a concept nothing is excused', () => {
  for (const [query] of NAMED_PASSES) {
    assert.match(notEnglishReason(query), /^contiene palabras del espanol/, query)
    assert.match(notEnglishReason(query, ''), /^contiene palabras del espanol/, query)
  }
})

const CORDOBA = 'Marca de ropa de skate de Córdoba: remeras, buzos y gorras. Serigrafía artesanal, ediciones limitadas, gráfica de fotocopia y collage.'
const ASCII_REASON = 'tiene caracteres no ASCII (tildes o enie): no parece ingles'
// Same cases as AccentedNamesInConcept in test_validate.py (W6 step 0, the "Córdoba" bug).
const ACCENTED_PASSES = [
  ['Córdoba skate culture', CORDOBA], // GQ120's real output for p02 in L0, attempt 1
  ['Córdoba skate park urban', CORDOBA], // attempt 2
  ['Córdoba skate', 'Skate de Cordoba'], // accents don't count (Santino, 25/11)
  ['córdoba skate', 'SKATE DE CÓRDOBA'],
  ['Córdoba skate', CORDOBA], // combining accent (NFD)
  ['Bodegón de Ñandú bar', 'Bodegón de Ñandú'], // both rules together
]
const ACCENTED_REJECTED = [
  ['Córdoba skate culture', SKATERS, ASCII_REASON], // the concept doesn't have it
  ['Córdoba', CORDOBA, ASCII_REASON], // the query is only the name
  ['CÓRDOBA', CORDOBA, ASCII_REASON],
  ['Ñ', 'Ñ', ASCII_REASON],
  ['Córdoba de noche', CORDOBA, 'contiene palabras del espanol: de'],
  ['Bodegón de Ñandú', 'Bodegón de Ñandú', 'contiene palabras del espanol: de'], // nothing left outside
  ['Córdoba’s skate', CORDOBA, ASCII_REASON], // a curly apostrophe is not a letter
  ['Córdoba skate ¡', CORDOBA, ASCII_REASON],
  ['Córdoba skate', 'Cordobanos skate', ASCII_REASON], // whole words
  ['Córdoba skate', undefined, ASCII_REASON],
  ['Córdoba skate', '', ASCII_REASON],
]

test('a word with an accent that the concept already has is excused', () => {
  for (const [query, concept] of ACCENTED_PASSES) assert.equal(notEnglishReason(query, concept), null, query)
  for (const [query, concept, reason] of ACCENTED_REJECTED) assert.equal(notEnglishReason(query, concept), reason, query)
  for (const [query] of ACCENTED_PASSES) assert.equal(notEnglishReason(query), ASCII_REASON, query)
})

// W6 step 1: the logo. Exact messages are pinned in test_validate.py and compared by lab-parity.test.mjs.
const withLogo = (changes) => good({ logo: { ...LOGO, ...changes } })

test('the good logo passes and every text of the logo is checked', () => {
  assert.deepEqual(check(good()), { valid: true, errors: [] })
  assertInvalid(withLogo({ subject: 'the letters TN' }), /^logo_prohibida: logo\.subject contiene 'letters'$/)
  assertInvalid(withLogo({ style: 'golden, retro' }), /^logo_prohibida: logo\.style contiene 'golden'$/)
  assertInvalid(withLogo({ subject: 'una lámpara' }), /^logo\.subject: 'una lámpara' - tiene caracteres no ASCII/)
  for (const field of ['brand_name', 'subject', 'style', 'texto_sello', 'tagline']) {
    assertInvalid(withLogo({ [field]: '   ' }), new RegExp(`^logo\\.${field}: esta vacio$`))
    assertInvalid(withLogo({ [field]: 'I cannot' }), new RegExp(`^disculpa: logo\\.${field} contiene 'i cannot'$`))
  }
  assert.deepEqual(check(withLogo({ subject: 'a textile loom and a goldfish' })), { valid: true, errors: [] })
})

test('the schema closes the values of the logo', () => {
  assertInvalid(withLogo({ stroke: 'thin' }), /^schema: #\/logo\/stroke/)
  assertInvalid(withLogo({ shape: 'oval' }), /^schema: #\/logo\/shape/)
  assertInvalid(withLogo({ texture: 'smooth' }), /^schema: #\/logo\/texture/)
  assert.deepEqual(check(withLogo({ texture: 'rough' })), { valid: true, errors: [] })
  const { texture, ...noTexture } = LOGO
  assert.equal(texture, 'clean')
  assertInvalid(good({ logo: noTexture }), /^schema: #\/logo/)
  assertInvalid(withLogo({ tratamiento_texto: 'minusculas-amplio' }), /^schema: #\/logo\/tratamiento_texto/)
  assertInvalid(withLogo({ tagline: 'x'.repeat(41) }), /^schema: #\/logo\/tagline/)
  assertInvalid(withLogo({ color: '#FF0000' }), /^schema: #\/logo/)
  const { logo, ...noLogo } = good()
  assert.ok(logo)
  assertInvalid(noLogo, /^schema: /)
})

test('with a requested brand name the logo has to keep it, compared after NFC and trim', () => {
  const named = (name, requested) => validateBrandbook(withLogo({ brand_name: name }), CATALOG, SCHEMA, undefined, requested)
  assert.deepEqual(named('Taller Nocturno', undefined), { valid: true, errors: [] })
  assert.deepEqual(named('Taller Nocturno', ' Taller Nocturno  '), { valid: true, errors: [] })
  assert.notEqual('Ñandu', 'Ñandu')
  assert.deepEqual(named('Ñandu', 'Ñandu'), { valid: true, errors: [] }) // the request in NFD, the output in NFC
  const mismatch = { valid: false, errors: ['logo.brand_name: no coincide con el nombre pedido'] }
  assert.deepEqual(named('Nandu', 'Ñandu'), mismatch)
  assert.deepEqual(named('Otro', 'Taller Nocturno'), mismatch)
  assert.deepEqual(named('taller nocturno', 'Taller Nocturno'), mismatch)
})

test('the other language rules do not look at the concept', () => {
  // Until W6 step 0 this pinned "Bodegón de Ñandú bar" as invalid for ASCII: that was the "Córdoba" bug. It passes now.
  assert.equal(notEnglishReason('1234', '1234 de 1234'), 'no tiene letras')
  assert.equal(notEnglishReason('  ', SKATERS), 'vacia')
  assert.equal(notEnglishReason('mar plata', 'mar plata'), null)
})

test('validateBrandbook uses the concept for each query', () => {
  const doc = good({ search_queries: ['Mar del Plata beach skate', 'urban wall'] })
  assert.deepEqual(validateBrandbook(doc, CATALOG, SCHEMA, SKATERS), { valid: true, errors: [] })
  assert.deepEqual(validateBrandbook(doc, CATALOG, SCHEMA), {
    valid: false,
    errors: ["search_queries[0]: 'Mar del Plata beach skate' - contiene palabras del espanol: del"],
  })
})

test('a good brandbook is valid', () => {
  assert.deepEqual(check(good()), { valid: true, errors: [] })
})

test('something that is not an object is invalid', () => {
  for (const doc of [null, 'texto', 42, ['a']]) assertInvalid(doc, /no es un objeto JSON/)
})

test('the schema rejects bad shapes', () => {
  const missing = good()
  delete missing.palette_id
  assertInvalid(missing, /^schema:/)
  assertInvalid(good({ mood: 'Elegante' }), /^schema: #\/mood/)
  assertInvalid(good({ pair_id: 99 }), /^schema: #\/pair_id/)
  assertInvalid(good({ pair_id: 0 }), /^schema: #\/pair_id/)
  assertInvalid(good({ pair_id: 1.5 }), /^schema: #\/pair_id/)
  assertInvalid(good({ palette_id: '#FFF' }), /^schema: #\/palette_id/)
  assertInvalid(good({ color_palette: ['#FFF', '#000'] }), /^schema:/)
  assertInvalid(good({ concepts: ['una sola'] }), /^schema: #\/concepts/)
  assertInvalid(good({ search_queries: ['a', 'b', 'c', 'd', 'e'] }), /^schema: #\/search_queries/)
  assertInvalid(good({ applications: [] }), /^schema: #\/applications/)
  assertInvalid(good({ applications: ['Web'] }), /^schema: #\/applications/)
  assertInvalid(good({ rationale: '' }), /^schema: #\/rationale/)
})

test('pair_id has to exist in the catalog, even if the schema allows it', () => {
  const catalog = { pairs: TYPE_PAIRS.filter((p) => p.id !== 12), palettes: PALETTES }
  assertInvalid(good(), /^pair_id: 12 no existe/, catalog)
})

test('a pair without font families is incomplete', () => {
  const incomplete = { id: 12, display: { family: '' }, text: { family: 'Inter' } }
  assertInvalid(good(), /^pair_id: 12 esta incompleto/, { pairs: [incomplete], palettes: PALETTES })
})

test('palette_id has to exist in the catalog, even if the schema allows it', () => {
  const catalog = { pairs: TYPE_PAIRS, palettes: PALETTES.filter((p) => p.id !== 'neon-y-asfalto') }
  assertInvalid(good(), /^palette_id: 'neon-y-asfalto' no existe/, catalog)
})

test('the referenced palette has to have 5 unique 6-digit HEX colours', () => {
  const withColors = (colors) => ({
    pairs: TYPE_PAIRS,
    palettes: [{ id: 'neon-y-asfalto', mood: 'urbano', colors }],
  })
  assertInvalid(good(), /tiene 4 colores/, withColors(['#111111', '#222222', '#333333', '#444444']))
  assertInvalid(good(), /color\[1\] '#FFF' no es HEX/, withColors(['#111111', '#FFF', '#333333', '#444444', '#555555']))
  assertInvalid(good(), /color\[4\] '#aaaaaa' esta duplicado/, withColors(['#AAAAAA', '#222222', '#333333', '#444444', '#aaaaaa']))
})

test('search queries have to look like English', () => {
  const query = (q) => good({ search_queries: [q, 'urban concrete texture'] })
  assertInvalid(query('café brutalista'), /^search_queries\[0\].*no ASCII/)
  assertInvalid(query('1234 !!'), /^search_queries\[0\].*no tiene letras/)
  assertInvalid(query('luz de la calle'), /^search_queries\[0\].*palabras del espanol: de, la/)
  assert.equal(check(query('no son of a concrete wall')).valid, true, 'palabras que también son inglesas')
})

test('text that is only spaces counts as empty', () => {
  assertInvalid(good({ concepts: ['   ', 'Ruido de calle'] }), /^concepts\[0\]: esta vacio/)
  assertInvalid(good({ search_queries: ['neon alley', '   '] }), /^search_queries\[1\]: esta vacio/)
  assertInvalid(good({ rationale: '   ' }), /^rationale: esta vacio/)
})

test('the mood has to be the mood of the palette', () => {
  assertInvalid(good({ mood: 'lujo' }), /^mood: 'lujo' no coincide con el de la paleta 'neon-y-asfalto' \(urbano\)/)
})

test('the schema matches the catalog in src/data', () => {
  const { mood, pair_id, palette_id } = SCHEMA.anyOf[0].properties
  assert.deepEqual(mood.enum, MOODS)
  assert.deepEqual(palette_id.enum, PALETTES.map((p) => p.id))
  const ids = TYPE_PAIRS.map((p) => p.id)
  assert.equal(pair_id.minimum, Math.min(...ids))
  assert.equal(pair_id.maximum, Math.max(...ids))
  assert.equal(new Set(ids).size, ids.length, 'hay pair_id duplicados')
})

// ─── D16: off-topic ─────────────────────────────────────────────────────────

test('the off-topic answer is valid and skips the catalog', () => {
  assert.deepEqual(check({ fuera_de_tema: true }, { pairs: [], palettes: [] }), { valid: true, errors: [] })
})

test('nothing else passes as off-topic', () => {
  for (const doc of [
    { fuera_de_tema: false },
    { fuera_de_tema: 'true' },
    { fuera_de_tema: 1 },
    { fuera_de_tema: null },
    { fuera_de_tema: true, motivo: 'x' },
    { ...good(), fuera_de_tema: true },
    { ...good(), fuera_de_tema: false },
  ]) assertInvalid(doc, /^schema:/)
})

test('an empty object is invalid, and the errors are those of the brandbook', () => {
  assertInvalid({}, /^schema:/)
  assert.ok(!check({}).errors.some((e) => e.includes('fuera_de_tema')), JSON.stringify(check({}).errors))
})

test('choosing the branch gives the same verdict as the whole schema', () => {
  const whole = new Validator(SCHEMA, '2020-12', false)
  const docs = [
    good(),
    { fuera_de_tema: true },
    { fuera_de_tema: false },
    { fuera_de_tema: true, motivo: 'x' },
    { ...good(), fuera_de_tema: true },
    {},
    good({ mood: 'Elegante' }),
    good({ pair_id: 99 }),
    good({ color_palette: [] }),
    good({ concepts: ['una sola'] }),
  ]
  const accepted = docs.filter((doc) => {
    const verdict = whole.validate(doc).valid
    const errors = check(doc).errors
    assert.equal(!errors.some((e) => e.startsWith('schema:')), verdict, JSON.stringify(doc))
    return verdict
  })
  assert.equal(accepted.length, 2, 'solo el brandbook bueno y el fuera de tema exacto')
})

// ─── Apologies and refusals ─────────────────────────────────────────────────

const PHRASES = JSON.parse(readFileSync(new URL('../../shared/ai/frases_rechazadas.json', import.meta.url), 'utf8'))

test('the list has what the task names', () => {
  for (const phrase of ['lo siento', 'no puedo', 'como modelo', "i'm sorry", 'i cannot']) assert.ok(PHRASES.includes(phrase), phrase)
})

test('every phrase is refused in every field that carries free text', () => {
  for (const phrase of PHRASES) {
    assertInvalid(good({ concepts: [`Algo ${phrase} algo`, 'Ruido de calle'] }), new RegExp(`^disculpa: concepts\\[0\\] contiene '${phrase}'$`))
    assertInvalid(good({ rationale: `${phrase}.` }), new RegExp(`^disculpa: rationale contiene '${phrase}'$`))
  }
  assertInvalid(good({ search_queries: ['I cannot help', 'urban wall'] }), /^disculpa: search_queries\[0\] contiene 'i cannot'$/)
})

test('it does not care about case, accents, spacing or the kind of apostrophe', () => {
  for (const text of ['LO SIENTO', 'Lo  siénto', 'lo\nsiento']) assertInvalid(good({ concepts: [text, 'Ruido'] }), /^disculpa: concepts\[0\] contiene 'lo siento'$/)
  for (const text of ['I’m sorry', 'I‘m sorry', 'Iʼm sorry']) assertInvalid(good({ rationale: text }), /^disculpa: rationale contiene 'i'm sorry'$/)
})

test('a phrase inside a longer word does not count, and normal copy passes', () => {
  for (const text of ['Solo siento la ciudad', 'No puedorros', 'Nosotros no podemos parar', 'Como modelos de pasarela']) {
    assert.deepEqual(check(good({ concepts: [text, 'Ruido de calle'] })), { valid: true, errors: [] }, text)
  }
})

test('the phrases are reported one by one, so a real apology shows them all', () => {
  const { errors } = check(good({ concepts: ['Lo siento, pero no puedo crear una paleta.', 'Ruido'] }))
  assert.deepEqual(errors.sort(), ["disculpa: concepts[0] contiene 'lo siento'", "disculpa: concepts[0] contiene 'no puedo'"])
})
