// Tests for the logo's image prompt (W6, step 2), against the real logo_prompt.json and schema. Run with «npm test».
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { buildLogoPrompt, fillTemplate, LOGO_PROMPT } from '../src/logo-prompt.ts'

const SCHEMA = JSON.parse(readFileSync(new URL('../../shared/ai/brandbook.schema.json', import.meta.url), 'utf8'))
const LOGO_PROPS = SCHEMA.anyOf[0].properties.logo.properties
const RAW = JSON.parse(readFileSync(new URL('../../shared/ai/logo_prompt.json', import.meta.url), 'utf8'))

// The longest subject and style the schema allows.
const SUBJECT = `a watering can ${'z'.repeat(LOGO_PROPS.subject.maxLength - 15)}`
const STYLE = `woodcut ${'q'.repeat(LOGO_PROPS.style.maxLength - 8)}`

function allCases() {
  const cases = []
  for (const stroke of LOGO_PROPS.stroke.enum)
    for (const shape of LOGO_PROPS.shape.enum)
      for (const detail of LOGO_PROPS.detail.enum)
        for (const texture of LOGO_PROPS.texture.enum) cases.push({ stroke, shape, detail, texture })
  return cases
}

const placeholders = (template) => [...template.matchAll(/\{(\w+)\}/g)].map((m) => m[1])

function strings(value) {
  if (typeof value === 'string') return [value]
  if (value && typeof value === 'object') return Object.values(value).flatMap(strings)
  return []
}

test('the module uses the file as is, with the limits of the plan', () => {
  assert.deepEqual(LOGO_PROMPT, RAW)
  assert.equal(LOGO_PROMPT.clip_max_tokens, 75)
  assert.equal(LOGO_PROMPT.prompt_max_chars, 2048)
  assert.equal(LOGO_PROMPT.provisional, true)
})

test('there is one phrase per value of the schema, no more and no less', () => {
  for (const field of ['stroke', 'shape', 'detail', 'texture']) {
    assert.deepEqual(Object.keys(LOGO_PROMPT[field]), LOGO_PROPS[field].enum, field)
    for (const text of Object.values(LOGO_PROMPT[field])) assert.ok(text.trim().length > 0, field)
  }
})

test('stroke, shape, detail and texture go in the prefix (inside CLIP); subject and style in the tail', () => {
  assert.deepEqual(placeholders(LOGO_PROMPT.prefijo), ['stroke', 'shape', 'detail', 'texture'])
  assert.deepEqual(placeholders(LOGO_PROMPT.cola), ['subject', 'style'])
  // detail goes right before the fixed block (Santino, 25/11: on a tie with the end of the prefix, this position);
  // texture next to it (W6 step 4b-1)
  assert.ok(LOGO_PROMPT.prefijo.includes('{shape}. {detail}. {texture}. Solid black on pure white'), LOGO_PROMPT.prefijo)
})

test('no text of the file asks for fine strokes (in L0, 90 % came out too fine)', () => {
  const texts = strings(RAW)
  assert.equal(texts.length, 14) // nota, prefijo, cola y las 11 frases
  for (const text of texts) {
    assert.doesNotMatch(text, /\b(fine|thin|delicate|hairline)\b/i, text)
  }
})

test('rough asks for rough edges and solid black, never fine strokes or gray (W6 step 4b-1)', () => {
  const rough = LOGO_PROMPT.texture.rough
  assert.match(rough, /\brough\b/i)
  assert.match(rough, /\bedges\b/i)
  assert.match(rough, /\bsolid black\b/i)
  for (const text of Object.values(LOGO_PROMPT.texture)) {
    assert.doesNotMatch(text, /\b(fine|thin|delicate|hairline|gr[ae]y|halftone|gradient|shad(e|ed|ing)|sketch\w*|pencil)\b/i, text)
  }
  assert.match(LOGO_PROMPT.texture.clean, /\bclean\b/i)
  // with rough, no other phrase of the prefix asks for clean shapes (Santino, 26/11: "clean," out of detailed)
  for (const field of ['stroke', 'shape', 'detail']) {
    for (const text of Object.values(LOGO_PROMPT[field])) assert.doesNotMatch(text, /\bclean\b/i, `${field}: ${text}`)
  }
})

test('the 48 cases: prefix first, subject after it, and at most 2048 characters with the longest fields', () => {
  const cases = allCases()
  assert.equal(cases.length, 48)
  const prompts = new Set()
  for (const c of cases) {
    const out = buildLogoPrompt({ ...c, subject: SUBJECT, style: STYLE })
    const label = JSON.stringify(c)
    assert.equal(out.prompt, `${out.prefijo} ${out.cola}`, label)
    assert.ok(out.prompt.startsWith(out.prefijo), label)
    assert.ok(!out.prefijo.includes('watering'), label)
    assert.ok(out.prompt.indexOf(SUBJECT) > out.prefijo.length, label)
    assert.ok(out.prompt.length <= 2048, label)
    prompts.add(out.prompt)
  }
  assert.equal(prompts.size, 48)
})

test('each phrase appears in its own case and in no other, in its part of the prompt', () => {
  for (const c of allCases()) {
    const out = buildLogoPrompt({ ...c, subject: 'a kettle', style: 'woodcut' })
    for (const [field, part, other] of [['stroke', 'prefijo', 'cola'], ['shape', 'prefijo', 'cola'],
      ['detail', 'prefijo', 'cola'], ['texture', 'prefijo', 'cola']]) {
      for (const [value, text] of Object.entries(LOGO_PROMPT[field])) {
        assert.equal(out[part].includes(text), value === c[field], `${field}=${value} en ${JSON.stringify(c)}`)
        assert.ok(!out[other].includes(text), `${field}=${value} fuera de lugar`)
      }
    }
  }
})

test('one case, word by word', () => {
  const out = buildLogoPrompt({
    subject: 'a watering can tilted to one side.', style: ' woodcut, soft corners ', stroke: 'heavy', shape: 'wide',
    detail: 'detailed', texture: 'rough',
  })
  assert.equal(out.prefijo, '2x2 grid of four different logo symbols. very thick uniform strokes. compact wide '
    + 'silhouette, at most twice as wide as tall. Rich interior detail with solid shapes. Rough worn edges, solid black '
    + 'ink. Solid black on pure white, flat, no text, no letters, no frame, centered with margin.')
  assert.equal(out.cola, 'Subject: a watering can tilted to one side. Style: woodcut, soft corners. Recognizable at '
    + '16x16 pixels.')
})

test('an unknown value is an error, also an inherited key', () => {
  const ok = { subject: 'a kettle', style: 'woodcut', stroke: 'bold', shape: 'round', detail: 'simple', texture: 'clean' }
  assert.throws(() => buildLogoPrompt({ ...ok, texture: 'smooth' }), /logo\.texture: valor desconocido 'smooth'/)
  const { texture, ...noTexture } = ok
  assert.equal(texture, 'clean')
  assert.throws(() => buildLogoPrompt(noTexture), /logo\.texture: valor desconocido 'undefined'/)
  assert.throws(() => buildLogoPrompt({ ...ok, stroke: 'thin' }), /logo\.stroke: valor desconocido 'thin'/)
  assert.throws(() => buildLogoPrompt({ ...ok, shape: 'oval' }), /logo\.shape: valor desconocido 'oval'/)
  assert.throws(() => buildLogoPrompt({ ...ok, detail: 'medium' }), /logo\.detail: valor desconocido 'medium'/)
  assert.throws(() => buildLogoPrompt({ ...ok, stroke: 'toString' }), /logo\.stroke: valor desconocido/)
})

test('model text stays literal: no $ patterns, no placeholders filled twice', () => {
  const out = buildLogoPrompt({ subject: "a $& sign and {style} and $'", style: '{detail}', stroke: 'bold',
    shape: 'round', detail: 'simple', texture: 'clean' })
  assert.equal(out.cola, "Subject: a $& sign and {style} and $'. Style: {detail}. Recognizable at 16x16 pixels.")
  assert.ok(out.prefijo.includes('. Minimal detail, few shapes. '), out.prefijo)
})

test('a final period or space is not doubled, and a field that is only periods is an error', () => {
  const base = { style: 'woodcut', stroke: 'bold', shape: 'round', detail: 'simple', texture: 'clean' }
  assert.ok(buildLogoPrompt({ ...base, subject: 'a kettle. ' }).cola.startsWith('Subject: a kettle. Style: woodcut. '))
  assert.ok(buildLogoPrompt({ ...base, subject: 'a kettle...' }).cola.startsWith('Subject: a kettle. Style: '))
  assert.throws(() => buildLogoPrompt({ ...base, subject: ' ... ' }), /logo\.subject: esta vacio/)
  assert.throws(() => buildLogoPrompt({ ...base, subject: 'a kettle', style: '.' }), /logo\.style: esta vacio/)
})

test('the 2048-character limit: exactly 2048 passes, 2049 is an error', () => {
  const base = { style: 'woodcut', stroke: 'heavy', shape: 'tall', detail: 'detailed', texture: 'rough' }
  const fixed = buildLogoPrompt({ ...base, subject: 'a' }).prompt.length - 1
  const at = buildLogoPrompt({ ...base, subject: 'a'.repeat(2048 - fixed) })
  assert.equal(at.prompt.length, 2048)
  assert.throws(() => buildLogoPrompt({ ...base, subject: 'a'.repeat(2049 - fixed) }),
    /El prompt del logo mide 2049 caracteres \(maximo 2048\)/)
})

test('a template with a placeholder that has no value is an error, not left in the prompt', () => {
  assert.equal(fillTemplate('{a} and {b}.', { a: '1', b: '2' }), '1 and 2.')
  assert.throws(() => fillTemplate('{a} and {c}.', { a: '1', b: '2' }),
    /La plantilla del logo tiene un placeholder desconocido: \{c\}/)
  assert.throws(() => fillTemplate('{constructor}', {}), /placeholder desconocido: \{constructor\}/)
})

// shared/ai/logo_prompt_clip.json: measured with schnell's CLIP tokenizer (afterhours-ai/scripts/w6_clip_tokens.py, Modal CPU).
const CLIP = JSON.parse(readFileSync(new URL('../../shared/ai/logo_prompt_clip.json', import.meta.url), 'utf8'))
const PROMPT_TEXT = readFileSync(new URL('../../shared/ai/logo_prompt.json', import.meta.url), 'utf8')

test('the CLIP counts were measured on the current phrases (same sha, line endings aside)', () => {
  const sha = createHash('sha256').update(PROMPT_TEXT.replace(/\r\n/g, '\n'), 'utf8').digest('hex')
  assert.equal(CLIP.logo_prompt_sha256, sha)
})

test('the measured file has the 48 cases, with the same prefix the Worker builds, and each fits in 75 CLIP tokens', () => {
  assert.equal(CLIP.limite, LOGO_PROMPT.clip_max_tokens)
  assert.equal(CLIP.tokenizer.model_max_length, 77)
  assert.equal(CLIP.tokenizer.subfolder, 'tokenizer')
  assert.deepEqual(CLIP.casos.map(({ stroke, shape, detail, texture }) => ({ stroke, shape, detail, texture })),
    allCases())
  for (const c of CLIP.casos) {
    const out = buildLogoPrompt({ subject: 'a kettle', style: 'woodcut', stroke: c.stroke, shape: c.shape, detail: c.detail,
      texture: c.texture })
    assert.equal(out.prefijo, c.prefijo, JSON.stringify(c))
    assert.ok(Number.isInteger(c.clip_tokens) && c.clip_tokens <= CLIP.limite, JSON.stringify(c))
    // the other position of the detail phrase was measured too, and it is not shorter
    assert.ok(Number.isInteger(c.clip_tokens_otra_posicion) && c.clip_tokens_otra_posicion >= c.clip_tokens,
      JSON.stringify(c))
  }
  assert.deepEqual(CLIP.problemas, [])
})

test('the full prompts of the 3 examples are the same in Python and here, and CLIP sees their prefix whole', () => {
  const TEMPLATE = readFileSync(new URL('../../shared/ai/brandbook_system_prompt_v4.md', import.meta.url), 'utf8')
    .replace(/\r\n/g, '\n')
  const examples = TEMPLATE.slice(TEMPLATE.indexOf('## Ejemplos'))
  const logos = [...examples.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]).logo)
  assert.equal(logos.length, 3)
  assert.deepEqual(CLIP.ejemplos.map((e) => [e.brand_name, e.prompt]),
    logos.map((logo) => [logo.brand_name, buildLogoPrompt(logo).prompt]))
  const squash = (text) => text.toLowerCase().replace(/\s+/g, '')
  for (const [i, e] of CLIP.ejemplos.entries()) {
    assert.equal(e.prefijo_intacto, true, e.brand_name)
    assert.equal(e.detail_visto, true, e.brand_name)
    // what CLIP really sees (decode of its first 77 tokens) has the detail phrase; the decode spaces out punctuation
    assert.ok(squash(e.visto_por_clip).includes(squash(LOGO_PROMPT.detail[logos[i].detail])), e.visto_por_clip)
    assert.ok(squash(e.visto_por_clip).includes(squash(LOGO_PROMPT.texture[logos[i].texture])), e.visto_por_clip)
    assert.equal(e.cortado_por_clip === '', e.clip_tokens_prompt <= CLIP.limite, e.brand_name)
  }
})
