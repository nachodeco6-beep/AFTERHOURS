/**
 * Validates a model's output with the same rules as afterhours-ai/validate.py:
 * shared/ai/brandbook.schema.json first, then the catalog and text checks. An off-topic answer
 * ({"fuera_de_tema": true}, D16) only has to match the schema: it has nothing to check in the catalog.
 * test/lab-parity.test.mjs fails if the two validators disagree.
 */
import { Validator } from '@cfworker/json-schema'
import type { Schema } from '@cfworker/json-schema'
import REJECTED_PHRASES from '../../shared/ai/frases_rechazadas.json' with { type: 'json' }
import LOGO_FORBIDDEN_PHRASES from '../../shared/ai/logo_frases_prohibidas.json' with { type: 'json' }
import type { Logo } from '../../shared/types.ts'

export interface CatalogPair {
  id: number
  display: { family: string }
  text: { family: string }
}

export interface CatalogPalette {
  id: string
  mood: string
  colors: readonly string[]
}

export interface Catalog {
  pairs: readonly CatalogPair[]
  palettes: readonly CatalogPalette[]
}

export interface ValidationResult {
  valid: boolean
  errors: string[]
}

const HEX_RE = /^#[0-9A-Fa-f]{6}$/

// Words that give away Spanish in a search query. Leaves out, on purpose, those that
// are also English words ("a", "no", "son"), to avoid false positives.
const SPANISH_STOPWORDS = new Set([
  'de', 'la', 'el', 'los', 'las', 'un', 'una', 'unos', 'unas',
  'con', 'para', 'por', 'del', 'al', 'que', 'en', 'es', 'muy',
])

/** No accents, lowercase, straight apostrophes, single spaces: same as normalize_text in validate.py. */
function normalizeText(text: string): string {
  return text.normalize('NFD').replace(/\p{Mn}/gu, '').toLowerCase().replace(/[’ʼ‘]/g, "'").replace(/\s+/g, ' ')
}

/**
 * Which words of the query fall inside a name the concept already has. Same as named_span_covers in validate.py.
 * From each word off the list, takes the longest run that appears in the concept and trims it until it ends off the
 * list. It has to be the longest: with the short run "de la", "luz de la calle" would leave two common words outside
 * and pass. Both ends off the list stop "beach de noche". A run with no listed word is not covered: there is nothing
 * to excuse, and it would leave no words outside.
 */
function namedSpanCovers(words: string[], conceptWords: string[]): boolean[] {
  const haystack = ` ${conceptWords.join(' ')} `
  const covered = words.map(() => false)
  words.forEach((word, start) => {
    if (SPANISH_STOPWORDS.has(word)) return
    let end = words.length
    while (end > start + 1 && !haystack.includes(` ${words.slice(start, end).join(' ')} `)) end--
    while (end > start && SPANISH_STOPWORDS.has(words[end - 1])) end--
    if (words.slice(start, end).some((w) => SPANISH_STOPWORDS.has(w))) covered.fill(true, start, end)
  })
  return covered
}

/**
 * What stays outside the names has to have at least one word, and none on the list. A name is a run from
 * namedSpanCovers or a word with an accent that the concept already has (named). Same as is_excused_by_concept.
 */
function isExcusedByConcept(words: string[], named: boolean[], concept: string): boolean {
  const spans = namedSpanCovers(words, normalizeText(concept).match(/[a-z]+/g) ?? [])
  const outside = words.filter((_, i) => !(spans[i] || named[i]))
  return outside.length > 0 && !outside.some((w) => SPANISH_STOPWORDS.has(w))
}

const isAscii = (text: string): boolean => [...text].every((c) => c.codePointAt(0)! <= 127)
const isLetter = (c: string): boolean => /^\p{L}$/u.test(c)
/** Runs of letters. On ASCII text it gives the same as [a-z]+ on the lowercased text. */
const letterWords = (text: string): string[] => text.match(/\p{L}+/gu) ?? []
/** No accents: "córdoba" -> "cordoba". Same as normalizeText, for one word. */
const stripMarks = (word: string): string => word.normalize('NFD').replace(/\p{Mn}/gu, '')

const ASCII_REASON = 'tiene caracteres no ASCII (tildes o enie): no parece ingles'

/**
 * Returns why a query doesn't look like English, or null when it does. Same rules as is_english in validate.py:
 * a word with an accent is excused only if the concept already has it (compared without accents or case),
 * anything else outside ASCII that is not a letter never is, and what was excused can't be the whole query.
 */
export function notEnglishReason(query: string, concept?: string): string | null {
  const trimmed = query.trim()
  if (!trimmed) return 'vacia'
  const q = trimmed.normalize('NFC')
  const tokens = letterWords(q.toLowerCase())
  const words = tokens.map(stripMarks)
  const named = tokens.map((t) => !isAscii(t))
  if (!isAscii(q)) {
    const conceptWords = new Set(concept ? letterWords(normalizeText(concept)) : [])
    const stray = [...q].some((c) => !isAscii(c) && !isLetter(c))
    if (stray || !words.every((w, i) => !named[i] || conceptWords.has(w))) return ASCII_REASON
  }
  // \p{L}, like Python's isalpha: an excused "Ñ" is a letter in both.
  if (!/\p{L}/u.test(q)) return 'no tiene letras'
  const hits = [...new Set(words)].filter((w) => SPANISH_STOPWORDS.has(w)).sort()
  if ((!hits.length && !named.some(Boolean)) || (concept && isExcusedByConcept(words, named, concept))) return null
  return hits.length ? `contiene palabras del espanol: ${hits.join(', ')}` : ASCII_REASON
}

// Whole words only: "solo siento" does not contain "lo siento". Runs on normalized text, so ASCII is enough.
const wholeWordPatterns = (phrases: readonly string[]) =>
  phrases.map((phrase) => {
    const normalized = normalizeText(phrase)
    const escaped = normalized.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return { phrase: normalized, pattern: new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`) }
  })

const REJECTED = wholeWordPatterns(REJECTED_PHRASES)
/** What subject and style can't ask for: letters, words, numbers or colors (PROVISIONAL list). */
const LOGO_FORBIDDEN = wholeWordPatterns(LOGO_FORBIDDEN_PHRASES)

/** The name goes first so the log can tell this rule apart: it records the name, not the text. */
function apologyErrors(field: string, text: string): string[] {
  const normalized = normalizeText(text)
  return REJECTED.filter(({ pattern }) => pattern.test(normalized)).map(({ phrase }) => `disculpa: ${field} contiene '${phrase}'`)
}

const LOGO_TEXT_FIELDS = ['brand_name', 'subject', 'style', 'texto_sello', 'tagline'] as const
const LOGO_ENGLISH_FIELDS = ['subject', 'style'] as const

/** The requested name and the output's, after NFC and trim: "N" + a combining tilde is the same "Ñ". */
const sameName = (a: string, b: string): boolean => a.trim().normalize('NFC') === b.trim().normalize('NFC')

/** What the schema can't ask of the logo. Same order and messages as logo_errors in validate.py. */
function logoErrors(logo: Logo, brandName?: string): string[] {
  const errors = LOGO_TEXT_FIELDS.filter((field) => !logo[field].trim()).map((field) => `logo.${field}: esta vacio`)
  for (const field of LOGO_ENGLISH_FIELDS) {
    const value = logo[field]
    if (!value.trim()) continue
    const reason = notEnglishReason(value)
    if (reason) errors.push(`logo.${field}: '${value}' - ${reason}`)
    const normalized = normalizeText(value)
    for (const { phrase, pattern } of LOGO_FORBIDDEN) {
      if (pattern.test(normalized)) errors.push(`logo_prohibida: logo.${field} contiene '${phrase}'`)
    }
  }
  if (brandName !== undefined && !sameName(brandName, logo.brand_name)) errors.push('logo.brand_name: no coincide con el nombre pedido')
  for (const field of LOGO_TEXT_FIELDS) errors.push(...apologyErrors(`logo.${field}`, logo[field]))
  return errors
}

interface ShapedBrandbook {
  mood: string
  pair_id: number
  palette_id: string
  concepts: string[]
  search_queries: string[]
  applications: string[]
  rationale: string
  /** Missing only with a schema that has no logo */
  logo?: Logo
}

const OFF_TOPIC = 'fuera_de_tema'

/**
 * The schema's two branches share no key, so the document's keys say which one can accept it.
 * Validating against that branch gives the same verdict as the whole schema, with errors that name
 * the field instead of "matches no branch". test/validate.test.mjs compares the two.
 */
function branchFor(doc: object, schema: object): Schema {
  const { anyOf } = schema as { anyOf: (Schema & { properties: object })[] }
  return anyOf.find((branch) => OFF_TOPIC in branch.properties === OFF_TOPIC in doc)!
}

/**
 * Without a concept, no search query is excused. With brandName (the name the request brought), logo.brand_name has to
 * be that name.
 */
export function validateBrandbook(
  doc: unknown,
  catalog: Catalog,
  schema: object,
  concept?: string,
  brandName?: string,
): ValidationResult {
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) {
    return { valid: false, errors: ['el documento no es un objeto JSON'] }
  }

  // Without a valid shape the rest makes no sense: it assumes the fields exist and have the right type.
  const shape = new Validator(branchFor(doc, schema), '2020-12', false).validate(doc)
  if (!shape.valid) {
    return { valid: false, errors: shape.errors.map((e) => `schema: ${e.instanceLocation} - ${e.error}`) }
  }
  if (OFF_TOPIC in doc) return { valid: true, errors: [] }

  const obj = doc as ShapedBrandbook
  const errors: string[] = []

  const pair = catalog.pairs.find((p) => p.id === obj.pair_id)
  if (!pair) errors.push(`pair_id: ${obj.pair_id} no existe en el catalogo de pares`)
  else if (!pair.display.family || !pair.text.family) {
    errors.push(`pair_id: ${obj.pair_id} esta incompleto en el catalogo (sin display/text)`)
  }

  const palette = catalog.palettes.find((p) => p.id === obj.palette_id)
  if (!palette) {
    errors.push(`palette_id: '${obj.palette_id}' no existe en el catalogo de paletas`)
  } else {
    if (palette.colors.length !== 5) {
      errors.push(`palette_id: '${obj.palette_id}' tiene ${palette.colors.length} colores, se esperan 5`)
    }
    const seen = new Set<string>()
    palette.colors.forEach((color, i) => {
      if (!HEX_RE.test(color)) {
        errors.push(`palette_id: '${obj.palette_id}' color[${i}] '${color}' no es HEX de 6 digitos`)
        return
      }
      if (seen.has(color.toLowerCase())) {
        errors.push(`palette_id: '${obj.palette_id}' color[${i}] '${color}' esta duplicado`)
      }
      seen.add(color.toLowerCase())
    })
  }

  obj.search_queries.forEach((q, i) => {
    const reason = notEnglishReason(q, concept)
    if (reason) errors.push(`search_queries[${i}]: '${q}' - ${reason}`)
  })

  // The schema accepts " " because minLength counts spaces.
  for (const field of ['concepts', 'search_queries', 'applications'] as const) {
    obj[field].forEach((value, i) => {
      if (!value.trim()) errors.push(`${field}[${i}]: esta vacio`)
    })
  }
  if (!obj.rationale.trim()) errors.push('rationale: esta vacio')

  if (palette && obj.mood !== palette.mood) {
    errors.push(`mood: '${obj.mood}' no coincide con el de la paleta '${obj.palette_id}' (${palette.mood})`)
  }

  for (const field of ['concepts', 'search_queries'] as const) {
    obj[field].forEach((value, i) => errors.push(...apologyErrors(`${field}[${i}]`, value)))
  }
  errors.push(...apologyErrors('rationale', obj.rationale))

  if (obj.logo) errors.push(...logoErrors(obj.logo, brandName))

  return { valid: errors.length === 0, errors }
}
