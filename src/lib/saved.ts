/**
 * Saved boards, kept in the browser (localStorage). Pure apart from the
 * storage handed in, so it can be tested without a browser.
 *
 * A record holds everything needed to rebuild the board as it was: settings,
 * the concept (for keywords and notes), the photos in order with their credits,
 * and what was chosen in the Type Lab. Records are versioned: reading migrates
 * older ones and drops anything that doesn't look like a board.
 */
import type { Brandbook, Photo } from '../../shared/types.ts'
import { MOODS, type Mood } from '../data/moods.ts'
import type { DivergenceDismissal, PaletteOrigin } from './aiProposal.ts'
import { MAX_COLORS, MIN_COLORS, ROLES, type LabColor, type PaletteEdit, type Role } from './colorLab.ts'
import { hexToRgb, rgbToHex } from './color.ts'
import type { Template } from './compose.ts'
import { DEFAULT_FORMAT, FORMAT_ORDER, type Format } from './formats.ts'
import { esDhash, leerGlifosGuardados, leerLogo, leerOpcion, type SavedLogo } from './logoShape.ts'
import { DEFAULT_TYPE_STYLE, type PickedFonts, type TypeStyle } from './typography.ts'

export type { SavedLogo }

export const STORAGE_KEY = 'afterhours.boards'
/**
 * 1: first version. 2: adds the Color Lab palette. 3: AI fields, and unknown fields survive a save. 4: the logo (W6, step 12).
 * 5: the outlined texts of the logo (`logo.glifos`, W6 step 12c).
 */
export const SAVED_VERSION = 5

export interface SavedInclude {
  palette: boolean
  type: boolean
  keywords: boolean
  notes: boolean
}

export interface SavedBoard {
  version: number
  id: string
  /** ms since epoch */
  savedAt: number
  title: string
  template: Template
  format: Format
  include: SavedInclude
  notes: string | null
  pairOffset: number
  fonts: PickedFonts | null
  typeStyle: TypeStyle
  /** Palette edited in the Color Lab; null = the automatic one. */
  palette: PaletteEdit | null
  /** The tags of the idea: keywords and notes come from them. */
  concept: string[]
  photos: { photo: Photo; tag: string }[]
  /** Who put the active palette there (D22). «fotos» is what palette: null used to mean. */
  paletteOrigin: PaletteOrigin
  /** The AI palette as proposed, kept even when it isn't the active one (D22). */
  aiPalette: PaletteEdit | null
  /** The applied brandbook, whole (N9); null = the AI never touched this board. */
  ai: Brandbook | null
  /** A dismissed divergence notice: D and the photos of that moment (D23). */
  divergenceDismissal: DivergenceDismissal | null
  /** The AI logo: its brief and token, the option chosen and the fingerprints offered (v4). Null = none asked for. */
  logo: SavedLogo | null
  /**
   * Fields this version doesn't know, read from storage and written back flat
   * on save, so an older build never erases what a newer one stored (N9).
   */
  extras: Record<string, unknown>
}

/** The part of a board that counts as «its content»: what a save keeps. */
export type BoardContent = Omit<SavedBoard, 'version' | 'id' | 'savedAt'>

export const makeRecord = (content: BoardContent, id: string, savedAt: number): SavedBoard => ({ version: SAVED_VERSION, id, savedAt, ...content })

/** Same content ⇔ same signature (used to know if there are unsaved changes). */
export const signature = (c: BoardContent) =>
  JSON.stringify([
    c.title,
    c.template,
    c.format,
    c.include,
    c.notes,
    c.pairOffset,
    c.fonts,
    c.typeStyle,
    c.palette,
    c.concept,
    c.photos.map((p) => [p.photo.id, p.tag]),
    c.paletteOrigin,
    c.aiPalette,
    c.ai,
    c.divergenceDismissal,
    c.logo,
    c.extras,
  ])

export const contentOf = (r: SavedBoard): BoardContent => {
  const { version: _v, id: _i, savedAt: _s, ...content } = r
  return content
}

// ─── Reading (validation + migration) ───────────────────────────────────────

const TEMPLATES: Template[] = ['editorial', 'collage', 'grilla']
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): v is string => typeof v === 'string'
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

function readPhoto(v: unknown): Photo | null {
  if (!isObj(v) || !str(v.id) || !num(v.width) || !num(v.height) || !isObj(v.urls) || !isObj(v.author)) return null
  const { urls, author } = v
  if (![urls.thumb, urls.small, urls.regular, urls.full].every(str) || !str(author.name) || !str(author.profileUrl)) return null
  return {
    id: v.id,
    source: 'unsplash',
    width: v.width,
    height: v.height,
    color: str(v.color) ? v.color : null,
    alt: str(v.alt) ? v.alt : '',
    urls: { thumb: urls.thumb as string, small: urls.small as string, regular: urls.regular as string, full: urls.full as string },
    author: { name: author.name, profileUrl: author.profileUrl },
    pageUrl: str(v.pageUrl) ? v.pageUrl : '',
    unsplashId: str(v.unsplashId) ? v.unsplashId : v.id.replace(/^unsplash:/, ''),
  }
}

function readStyle(v: unknown): TypeStyle {
  if (!isObj(v)) return { ...DEFAULT_TYPE_STYLE }
  return {
    weight: num(v.weight) ? v.weight : null,
    leading: num(v.leading) ? v.leading : DEFAULT_TYPE_STYLE.leading,
    tracking: num(v.tracking) ? v.tracking : DEFAULT_TYPE_STYLE.tracking,
    uppercase: v.uppercase === true,
  }
}

function readPalette(v: unknown): PaletteEdit | null {
  if (!isObj(v) || !Array.isArray(v.colors) || !str(v.basis)) return null
  const colors: LabColor[] = []
  for (const c of v.colors) {
    const rgb = isObj(c) && str(c.hex) ? hexToRgb(c.hex) : null
    if (!isObj(c) || !rgb) return null
    const role = ROLES.includes(c.role as Role) ? (c.role as Role) : null
    colors.push({ hex: rgbToHex(rgb), locked: c.locked === true, role: role && !colors.some((o) => o.role === role) ? role : null, photoId: str(c.photoId) ? c.photoId : null })
  }
  return colors.length >= MIN_COLORS && colors.length <= MAX_COLORS ? { colors, basis: v.basis } : null
}

const phraseList = (x: unknown): x is string[] => Array.isArray(x) && x.length > 0 && x.every(str)

/** The applied brandbook as stored; a corrupt one is dropped as a field, the board opens anyway. */
function readBrandbook(v: unknown): Brandbook | null {
  if (!isObj(v) || !str(v.mood) || !MOODS.includes(v.mood as Mood) || !num(v.pair_id) || !str(v.palette_id) || !str(v.rationale)) return null
  if (!phraseList(v.concepts) || !phraseList(v.search_queries) || !phraseList(v.applications)) return null
  return {
    mood: v.mood as Mood,
    pair_id: v.pair_id,
    palette_id: v.palette_id,
    concepts: v.concepts,
    search_queries: v.search_queries,
    applications: v.applications,
    rationale: v.rationale,
  }
}

/** The stored logo; a corrupt one is dropped as a field, and a broken part of a good one falls back alone. */
function readLogo(v: unknown): SavedLogo | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null
  const o = v as Record<string, unknown>
  const brief = leerLogo(o.brief)
  if (!brief || !str(o.token) || o.token === '') return null
  return {
    brief,
    token: o.token,
    elegida: leerOpcion(o.elegida),
    ofrecidas: Array.isArray(o.ofrecidas) && o.ofrecidas.every(esDhash) ? o.ofrecidas : [],
    glifos: leerGlifosGuardados(o.glifos),
  }
}

function readDismissal(v: unknown): DivergenceDismissal | null {
  if (!isObj(v) || !num(v.d) || !Array.isArray(v.photoIds) || !v.photoIds.every(str)) return null
  return { d: v.d, photoIds: v.photoIds }
}

const ORIGINS: PaletteOrigin[] = ['fotos', 'ia', 'manual']

/** The top-level fields this version writes itself; anything else is kept in extras (N9). */
const KNOWN_KEYS = new Set([
  'version',
  'id',
  'savedAt',
  'title',
  'template',
  'format',
  'include',
  'notes',
  'pairOffset',
  'fonts',
  'typeStyle',
  'palette',
  'concept',
  'photos',
  'paletteOrigin',
  'aiPalette',
  'ai',
  'divergenceDismissal',
  'logo',
])

/**
 * One stored record, migrated to the current version; null if it isn't a
 * usable board. v1 → v2: no Color Lab yet, so the automatic palette.
 * v2 → v3: an edited palette was always by hand, so «manual»; none, «fotos».
 * v3 → v4: no logo yet, so none (the field is simply absent in older records).
 * v4 → v5: a logo without outlined texts yet, so `glifos: null` (absent in v4).
 */
export function readRecord(v: unknown): SavedBoard | null {
  if (!isObj(v) || !str(v.id) || !Array.isArray(v.photos)) return null
  const photos = v.photos
    .map((p) => (isObj(p) ? { photo: readPhoto(p.photo), tag: str(p.tag) ? p.tag : '' } : null))
    .filter((p): p is { photo: Photo; tag: string } => p !== null && p.photo !== null)
  if (!photos.length) return null
  const inc = isObj(v.include) ? v.include : {}
  const fonts = isObj(v.fonts) && num(v.fonts.display) && num(v.fonts.text) ? { display: v.fonts.display, text: v.fonts.text } : null
  const palette = readPalette(v.palette)
  const storedOrigin = ORIGINS.includes(v.paletteOrigin as PaletteOrigin) ? (v.paletteOrigin as PaletteOrigin) : null
  // an in-memory record carries its extras nested; stored ones have them flat
  const extras: Record<string, unknown> = isObj(v.extras) ? { ...v.extras } : {}
  for (const key of Object.keys(v)) if (!KNOWN_KEYS.has(key) && key !== 'extras') extras[key] = v[key]
  return {
    version: SAVED_VERSION,
    id: v.id,
    savedAt: num(v.savedAt) ? v.savedAt : 0,
    title: str(v.title) && v.title.trim() ? v.title : 'Moodboard',
    template: TEMPLATES.includes(v.template as Template) ? (v.template as Template) : 'editorial',
    // boards saved before formats existed were open-ended: the default lámina
    format: FORMAT_ORDER.includes(v.format as Format) ? (v.format as Format) : DEFAULT_FORMAT,
    include: {
      palette: inc.palette !== false,
      type: inc.type !== false,
      keywords: inc.keywords !== false,
      notes: inc.notes === true,
    },
    notes: str(v.notes) ? v.notes : null,
    pairOffset: num(v.pairOffset) ? Math.trunc(v.pairOffset) : 0,
    fonts,
    typeStyle: readStyle(v.typeStyle),
    palette,
    concept: Array.isArray(v.concept) ? v.concept.filter(str) : [],
    photos,
    // no active edit = the photos' palette, whatever was stored; with one, «ia» only if it said so
    paletteOrigin: palette === null ? 'fotos' : storedOrigin === 'ia' ? 'ia' : 'manual',
    aiPalette: readPalette(v.aiPalette),
    ai: readBrandbook(v.ai),
    divergenceDismissal: readDismissal(v.divergenceDismissal),
    logo: readLogo(v.logo),
    extras,
  }
}

/** Minimal storage interface (localStorage in the app, a fake in tests). */
export interface KeyValue {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

/** Every saved board, most recent first. Never throws. */
export function readBoards(storage: KeyValue | null): SavedBoard[] {
  if (!storage) return []
  try {
    const raw = storage.getItem(STORAGE_KEY)
    const list: unknown = raw ? JSON.parse(raw) : []
    if (!Array.isArray(list)) return []
    return list
      .map(readRecord)
      .filter((r): r is SavedBoard => r !== null)
      .sort((a, b) => b.savedAt - a.savedAt)
  } catch {
    return []
  }
}

/**
 * «ok-sin-glifos»: saved, but without the outlined texts of the logo because they did not fit (the board never fails for them).
 * The app has to say so: the logo opens with its symbol and the texts have to be assembled again.
 */
export type WriteResult = 'ok' | 'ok-sin-glifos' | 'full' | 'unavailable'

/** What goes to storage: the unknown fields back at the top level, where a newer version looks for them (N9). */
const toStored = ({ extras, ...known }: SavedBoard): Record<string, unknown> => ({ ...extras, ...known })

/** Stores the whole list. «full» when the browser ran out of room, «unavailable» when it doesn't let us store at all. */
export function writeBoards(storage: KeyValue | null, list: SavedBoard[]): Exclude<WriteResult, 'ok-sin-glifos'> {
  if (!storage) return 'unavailable'
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(list.map(toStored)))
    return 'ok'
  } catch (e) {
    const name = e instanceof Error ? e.name : ''
    return name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED' ? 'full' : 'unavailable'
  }
}

/**
 * Saves the list after upserting the board `id`. If the browser ran out of room, it tries ONCE MORE with that board's logo
 * glyphs left out (the biggest part of a project, and the one that can be asked for again): the board is saved with its logo and
 * the result says «ok-sin-glifos». The other boards keep theirs. Only if it does not fit even then, or there were no glyphs to
 * leave out, is it «full». Returns the list that is really in storage.
 */
export function guardarTablero(storage: KeyValue | null, list: SavedBoard[], id: string): { result: WriteResult; list: SavedBoard[] } {
  const res = writeBoards(storage, list)
  if (res !== 'full') return { result: res, list }
  const objetivo = list.find((r) => r.id === id)
  if (!objetivo?.logo?.glifos) return { result: 'full', list }
  const sin = list.map((r) => (r.id === id && r.logo ? { ...r, logo: { ...r.logo, glifos: null } } : r))
  return writeBoards(storage, sin) === 'ok' ? { result: 'ok-sin-glifos', list: sin } : { result: 'full', list }
}

// ─── List operations ────────────────────────────────────────────────────────

/** Adds or replaces a record, most recent first. */
export const upsert = (list: SavedBoard[], record: SavedBoard) => [record, ...list.filter((r) => r.id !== record.id)]

export const removeBoard = (list: SavedBoard[], id: string) => list.filter((r) => r.id !== id)

export function renameBoard(list: SavedBoard[], id: string, title: string): SavedBoard[] {
  const clean = title.trim().slice(0, 80)
  return clean ? list.map((r) => (r.id === id ? { ...r, title: clean } : r)) : list
}

/** A copy right after the original, titled «… (copia)». */
export function duplicateBoard(list: SavedBoard[], id: string, newId: string, now: number): SavedBoard[] {
  const original = list.find((r) => r.id === id)
  if (!original) return list
  const copy: SavedBoard = { ...original, id: newId, savedAt: now, title: `${original.title} (copia)`.slice(0, 80) }
  return [copy, ...list]
}

/** localStorage if the browser lets us use it (private modes may not). */
export function browserStorage(): KeyValue | null {
  try {
    const s = (globalThis as unknown as { localStorage?: KeyValue & { removeItem(key: string): void } }).localStorage
    if (!s) return null
    const probe = `${STORAGE_KEY}.probe`
    s.setItem(probe, '1')
    s.removeItem(probe)
    return s
  } catch {
    return null
  }
}

export const newId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `b${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`)
