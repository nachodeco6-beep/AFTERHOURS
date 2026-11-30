import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { TYPE_PAIRS } from '../src/data/typePairs.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** "JetBrains Mono" and the slug "jetbrains-mono" meet at "jetbrainsmono". */
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')
const keyOf = (family: string, weight: number, italic: boolean) => `${norm(family)}|${weight}|${italic ? 'italic' : 'normal'}`

/** What a main.tsx-like source loads from @fontsource: `import '@fontsource/<slug>/<weight>[-italic]'`. */
function shippedFonts(source: string): Set<string> {
  const shipped = new Set<string>()
  for (const m of source.matchAll(/^import\s+'@fontsource\/([a-z0-9-]+)\/(\d{3})(-italic)?'/gm)) {
    shipped.add(keyOf(m[1], Number(m[2]), m[3] === '-italic'))
  }
  return shipped
}

const mainSource = readFileSync(join(ROOT, 'src/main.tsx'), 'utf8')

test('the parser reads weight and style from the @fontsource imports of main.tsx', () => {
  const shipped = shippedFonts(mainSource)
  assert.ok(shipped.has(keyOf('Big Shoulders Display', 700, false)))
  assert.ok(shipped.has(keyOf('Big Shoulders Display', 900, false)))
  assert.ok(shipped.has(keyOf('Instrument Serif', 400, true)), 'italic is its own entry')
  assert.ok(!shipped.has(keyOf('Instrument Serif', 700, false)))
  assert.ok(!shipped.has(keyOf('Big Shoulders Display', 400, false)), 'the 400 of Big Shoulders is not loaded')
  assert.deepEqual(
    [...shippedFonts(`import '@fontsource/a-b/300-italic'\nimport "@fontsource/c/500"\nimport './x.css'`)],
    [keyOf('A B', 300, true)],
    'only single-quoted @fontsource imports of a numeric weight count',
  )
})

// Nacho, 29/11: "the weight in the catalog is the one the web loads". A pair of one of the site's own
// families (the ones main.tsx imports from @fontsource) can only ask for a weight and style that main.tsx imports.
test("every pair's headline and text ask only for weights and styles the web loads, for the site's own families", () => {
  const shipped = shippedFonts(mainSource)
  const own = new Set([...shipped].map((k) => k.split('|')[0]))
  assert.ok(own.size >= 3, 'main.tsx imports the site fonts from @fontsource')
  const missing: string[] = []
  let checked = 0
  for (const pair of TYPE_PAIRS) {
    for (const role of ['display', 'text'] as const) {
      const f = pair[role]
      if (!own.has(norm(f.family))) continue
      checked++
      const weight = f.weight ?? 400
      const italic = f.style?.fontStyle === 'italic'
      if (!shipped.has(keyOf(f.family, weight, italic))) {
        missing.push(`pair ${pair.id} ${role}: ${f.family} ${weight}${italic ? ' italic' : ''} is not imported in src/main.tsx`)
      }
    }
  }
  assert.ok(checked >= 3, 'the pairs use the site fonts')
  assert.deepEqual(missing, [])
})
