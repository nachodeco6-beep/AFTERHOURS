// Tests for the signature of the logo (W6, step 9): /generate signs it as logo_token and /logo only takes it back unchanged
// and in time. Run with «npm test». LOGO is the logo of the test documents, written by hand.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { firmarLogo, LOGO_CAMPOS, logoCanonico, verificarLogo } from '../src/logo-token.ts'
import { LOGO } from './support/logo.mjs'

const SECRET = 'logo-signing-secret-no-real'
const NOW = Date.UTC(2026, 10, 27, 12, 0, 0)
const TTL = 7 * 24 * 60 * 60 * 1000

const sign = (logo = LOGO, { secret = SECRET, now = NOW, ttl = TTL } = {}) => firmarLogo(logo, secret, now, ttl)

test('the fields are the 10 of the schema, in its order', async () => {
  const { readFileSync } = await import('node:fs')
  const schema = JSON.parse(readFileSync(new URL('../../shared/ai/brandbook.schema.json', import.meta.url), 'utf8'))
  const find = (node) => {
    if (node && typeof node === 'object') {
      if (node.properties?.logo) return node.properties.logo
      for (const value of Object.values(node)) {
        const found = find(value)
        if (found) return found
      }
    }
    return null
  }
  const logo = find(schema)
  assert.deepEqual([...LOGO_CAMPOS], Object.keys(logo.properties))
  assert.deepEqual([...LOGO_CAMPOS].sort(), [...logo.required].sort())
  assert.deepEqual(Object.keys(LOGO), [...LOGO_CAMPOS], 'el logo de prueba tiene los campos en el mismo orden')
})

test('a signed logo verifies, and gives back the logo', async () => {
  const token = await sign()
  assert.match(token, /^v1\.\d+\.[A-Za-z0-9_-]{43}$/)
  assert.equal(token.split('.')[1], String(NOW + TTL))
  const result = await verificarLogo({ ...LOGO }, token, SECRET, NOW)
  assert.deepEqual(result, { ok: true, logo: { ...LOGO } })
})

test('the token is the documented HMAC, checked with node:crypto (an implementation apart from Web Crypto)', async () => {
  const { createHmac } = await import('node:crypto')
  const token = await sign()
  const exp = NOW + TTL
  const canonical = JSON.stringify(Object.fromEntries(LOGO_CAMPOS.map((campo) => [campo, LOGO[campo]])))
  const mac = createHmac('sha256', SECRET).update(`afterhours-logo-v1\n${exp}\n${canonical}`).digest('base64url')
  assert.equal(token, `v1.${exp}.${mac}`)
  // And a token made only with node:crypto verifies.
  const other = { ...LOGO, tagline: 'Hecho a mano.' }
  const otherCanonical = JSON.stringify(Object.fromEntries(LOGO_CAMPOS.map((campo) => [campo, other[campo]])))
  const otherMac = createHmac('sha256', SECRET).update(`afterhours-logo-v1\n${exp}\n${otherCanonical}`).digest('base64url')
  assert.equal((await verificarLogo(other, `v1.${exp}.${otherMac}`, SECRET, NOW)).ok, true)
})

test('the order of the keys in the request does not matter: the canonical form is the schema order', async () => {
  const token = await sign()
  const reversed = Object.fromEntries(Object.entries(LOGO).reverse())
  assert.equal(logoCanonico(reversed), logoCanonico(LOGO))
  assert.equal((await verificarLogo(reversed, token, SECRET, NOW)).ok, true)
})

test('changing any of the 10 fields breaks the signature', async () => {
  const token = await sign()
  for (const campo of LOGO_CAMPOS) {
    const altered = { ...LOGO, [campo]: `${LOGO[campo]}x` }
    assert.deepEqual(await verificarLogo(altered, token, SECRET, NOW), { ok: false, motivo: 'firma' }, campo)
  }
  // A change that keeps the length: one letter swapped.
  const swapped = { ...LOGO, subject: LOGO.subject.replace('lamp', 'lump') }
  assert.deepEqual(await verificarLogo(swapped, token, SECRET, NOW), { ok: false, motivo: 'firma' })
})

test('a field more or less, or one that is not text, has no canonical form', async () => {
  const token = await sign()
  const { tagline, ...missing } = LOGO
  const cases = {
    'campo de más': { ...LOGO, color: 'black' },
    'campo de menos': missing,
    'número': { ...LOGO, stroke: 3 },
    'null': { ...LOGO, tagline: null },
    'objeto': { ...LOGO, subject: { text: LOGO.subject } },
    'arreglo': [LOGO],
    'null entero': null,
    'texto': JSON.stringify(LOGO),
  }
  assert.equal(typeof tagline, 'string')
  for (const [name, logo] of Object.entries(cases)) {
    assert.equal(logoCanonico(logo), null, name)
    assert.deepEqual(await verificarLogo(logo, token, SECRET, NOW), { ok: false, motivo: 'logo' }, name)
  }
  // An inherited field does not count as one of the 10.
  const inherited = Object.create({ tagline: LOGO.tagline })
  Object.assign(inherited, missing, { otro: 'x' })
  assert.equal(logoCanonico(inherited), null)
})

test('a token signed with another secret, IP_HASH_SECRET included, does not verify', async () => {
  for (const secret of ['otro-secreto', 'ip-secret-no-real', `${SECRET} `]) {
    const token = await sign(LOGO, { secret })
    assert.deepEqual(await verificarLogo(LOGO, token, SECRET, NOW), { ok: false, motivo: 'firma' }, secret)
  }
})

test('the expiry is inside the signature: moving it forward breaks it', async () => {
  const token = await sign()
  const [, exp, mac] = token.split('.')
  const later = `v1.${Number(exp) + 1}.${mac}`
  assert.deepEqual(await verificarLogo(LOGO, later, SECRET, NOW), { ok: false, motivo: 'firma' })
})

test('expiry: valid up to the millisecond before, expired at exp', async () => {
  const token = await sign()
  const exp = NOW + TTL
  assert.equal((await verificarLogo(LOGO, token, SECRET, exp - 1)).ok, true)
  assert.deepEqual(await verificarLogo(LOGO, token, SECRET, exp), { ok: false, motivo: 'vencido' })
  assert.deepEqual(await verificarLogo(LOGO, token, SECRET, exp + 1), { ok: false, motivo: 'vencido' })
})

test('malformed tokens are refused before any HMAC', async () => {
  const token = await sign()
  const [, exp, mac] = token.split('.')
  const cases = [
    undefined,
    null,
    42,
    '',
    `v2.${exp}.${mac}`,
    `v1.${exp}.${mac}=`,
    `v1.${exp}.${mac.slice(1)}`,
    `v1.${exp}.${mac}A`,
    `v1.0${exp}.${mac}`,
    `v1.-${exp}.${mac}`,
    `v1.${exp}`,
    `${token} `,
    `v1.${exp}.${mac.replace(/^./, '+')}`,
    // 17 digits: refused by the pattern.
    `v1.99999999999999999.${mac}`,
    // 16 digits that pass the pattern but are not a safe integer (Number() gives 9007199254740992): only isSafeInteger stops it.
    `v1.9007199254740993.${mac}`,
  ]
  for (const bad of cases) {
    assert.deepEqual(await verificarLogo(LOGO, bad, SECRET, NOW), { ok: false, motivo: 'token' }, String(bad))
  }
})

test('signing a logo without its canonical form is a bug and throws', async () => {
  await assert.rejects(sign({ ...LOGO, extra: 'x' }), /10 campos/)
})
