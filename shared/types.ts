/**
 * Types shared by the Workers (worker/, worker-ai/) and the front end (src/).
 * Type-only: nothing here ends up in any bundle.
 */
import type { Mood } from '../src/data/moods.ts'

export interface PhotoUrls {
  /** ~200 px wide */
  thumb: string
  /** ~400 px wide */
  small: string
  /** ~1080 px wide */
  regular: string
  /** original size */
  full: string
}

/** A photo normalised from the Unsplash API. URLs are hotlinked untouched (ixid included). */
export interface Photo {
  /** 'unsplash:<id>' */
  id: string
  source: 'unsplash'
  width: number
  height: number
  /** Dominant colour as HEX, as sent by Unsplash */
  color: string | null
  alt: string
  urls: PhotoUrls
  /** profileUrl carries the UTM referral parameters */
  author: { name: string; profileUrl: string }
  /** The photo's page on Unsplash, with UTM referral parameters */
  pageUrl: string
  /** Raw Unsplash id, needed for /download */
  unsplashId: string
}

export interface SearchResponse {
  total: number
  photos: Photo[]
}

export interface DownloadResponse {
  url: string
}

export type ApiErrorCode =
  | 'invalid_params'
  | 'origin_not_allowed'
  | 'not_found'
  | 'method_not_allowed'
  | 'missing_key'
  | 'invalid_key'
  | 'rate_limited'
  | 'unsplash_error'
  | 'unsplash_unreachable'

export interface ApiErrorBody {
  error: {
    code: ApiErrorCode
    message: string
    /** HTTP status Unsplash answered with, when the error came from Unsplash */
    upstreamStatus?: number
    /** Value of Unsplash's X-Ratelimit-Remaining header, when present */
    rateLimitRemaining?: number
  }
}

// ─── AI Worker (worker-ai/) ─────────────────────────────────────────────────

export type LogoStroke = 'heavy' | 'bold' | 'medium'
export type LogoShape = 'square' | 'round' | 'wide' | 'tall'
/** simple goes to the light image model; detailed to the one chosen in L1 (both schnell until then) */
export type LogoDetail = 'simple' | 'detailed'
/** rough: rough edges are the design (fanzine, engraving, worn stamp, photocopy); independent of detail (D28.11) */
export type LogoTexture = 'clean' | 'rough'
/** Case and spacing of the name (P8). Wide spacing only in uppercase */
export type TratamientoTexto =
  | 'mayusculas-ajustado'
  | 'mayusculas-normal'
  | 'mayusculas-amplio'
  | 'minusculas-ajustado'
  | 'minusculas-normal'
  | 'titulo-ajustado'
  | 'titulo-normal'

/** The logo the model describes (schema v5, D28). The code builds the image prompt from it. */
export interface Logo {
  /** The requested brandName as is, or one the model proposed. 1 to 40 characters */
  brand_name: string
  /** In English: one concrete object. No letters, words, numbers or colors. 3 to 200 characters */
  subject: string
  /** In English, up to 60 characters. No stroke or shape words: stroke and shape say that */
  style: string
  stroke: LogoStroke
  shape: LogoShape
  detail: LogoDetail
  texture: LogoTexture
  tratamiento_texto: TratamientoTexto
  /** In Spanish: the text around the symbol in the round version. Up to 24 characters (PROVISIONAL) */
  texto_sello: string
  /** In Spanish, up to 40 characters (PROVISIONAL) */
  tagline: string
}

/**
 * Art direction chosen by the model: what the web applies and saves with the project (D15).
 * The model's whole output is GeneratedBrandbook.
 */
export interface Brandbook {
  /** Always the mood of the chosen palette */
  mood: Mood
  /** Id of an entry in TYPE_PAIRS */
  pair_id: number
  /** Id of an entry in PALETTES */
  palette_id: string
  /** 2 to 4 brand phrases in Spanish */
  concepts: string[]
  /** 2 to 4 Unsplash searches in English */
  search_queries: string[]
  /** 1 to 6 lowercase slugs (web, social, print…) */
  applications: string[]
  rationale: string
}

/** The model's whole output. Mirrors shared/ai/brandbook.schema.json (v5). */
export interface GeneratedBrandbook extends Brandbook {
  logo: Logo
}

export interface GenerateRequest {
  /** The idea in natural language, 3 to 500 characters */
  concept: string
  /** The brand's name, 1 to 40 characters. Without it, the model proposes one in logo.brand_name */
  brandName?: string
  /** Random UUID the web generates once and keeps in localStorage */
  clientId: string
  /** Turnstile token. Single use and valid for 300 s: every request needs a new one, retries too */
  turnstileToken: string
}

/** What GET /quota answers, and what /generate adds to its answers */
export interface QuotaInfo {
  /** Generations left right now: the browser's, the IP's, and 0 if the global cap is closed */
  remaining: number
  /** ISO in UTC: when the next attempt comes back. Null if the quota is full */
  resetAt: string | null
}

interface GenerationMetrics extends QuotaInfo {
  /** The Gemini model that answered */
  model: string
  /** Only the call that answered: no backoff, no failed attempts */
  latency_ms: number
  /** All the calls that got a 200, invalid outputs included */
  tokens_in: number
  /** Everything generated, thoughts included. The lab's tokens_out is tokens_out - tokens_thoughts */
  tokens_out: number
  /** The thoughts part of tokens_out: already counted there, don't add them */
  tokens_thoughts: number
}

export interface GenerateBrandbookResponse extends GenerationMetrics {
  brandbook: GeneratedBrandbook
  /**
   * The Worker's signature of brandbook.logo (W6): POST /logo only takes that logo, unchanged, with this token.
   * `v1.<expiry in ms>.<HMAC>`; it expires after LOGO_TOKEN_TTL_MS (7 days, PROVISIONAL)
   */
  logo_token: string
}

/** The request isn't a brand (D16). Doesn't spend an attempt; `remaining` is unchanged */
export interface GenerateOffTopicResponse extends GenerationMetrics {
  fuera_de_tema: true
}

/** Tell them apart by the key: `'brandbook' in response` */
export type GenerateResponse = GenerateBrandbookResponse | GenerateOffTopicResponse

export interface LogoRequest {
  clientId: string
  /** A new Turnstile token: the one of /generate was already used */
  turnstileToken: string
  /** brandbook.logo exactly as /generate answered it */
  logo: Logo
  /** The logo_token /generate answered with that logo */
  logo_token: string
}

/** The small version of a symbol, thickened for 16 or 32 px (D28.3) */
export interface LogoSmallVersion {
  svg: string
  /** false: even with the cap the stroke stays below 1 px (it is delivered anyway) */
  llega: boolean
}

/** One option to choose from. The SVGs are black (#000000): the web recolors them by rewriting the fills */
export interface LogoOption {
  /** Which grid it came from (1, or 2 if a second grid was needed, D28.4) */
  grilla: 1 | 2
  /** Quadrant of its grid, 1 to 4 */
  q: number
  /** dHash of 64 bits in 16 hex digits: the fingerprint (step 13) */
  dhash: string
  caso: 'cuadrado' | 'ancho' | 'alto'
  textura: LogoTexture
  nodos: number
  /** The large version, editable (plan_W6.md, section 10) */
  svg: string
  chica: { '16': LogoSmallVersion; '32': LogoSmallVersion }
}

/** What POST /logo answers: 1 to 4 options. remaining and resetAt are the logo quota, not the text one */
export interface LogoResponse extends QuotaInfo {
  opciones: LogoOption[]
  /** The backend of the first grid */
  backend: 'workers-ai' | 'modal'
  grillas: 1 | 2
}

/** One glyph of /nombre: `d` is null for a space. 1000 units per em, y down, baseline at 0 (plan_W6.md, section 11) */
export interface NombreGlifo {
  texto: string
  x: number
  avance: number
  d: string | null
}

/** One outlined text as POST /logo-nombre answers it: what armarLogo of the web needs, nothing else */
export interface NombreContornos {
  /** The text after the box (upper, lower, title or as it comes) */
  texto: string
  /** null: "como viene" with normal spacing (the tagline, today) */
  tratamiento: TratamientoTexto | null
  unidades_em: 1000
  fill_rule: 'nonzero'
  glifos: NombreGlifo[]
  metricas: { alto_mayuscula: number; avance: number }
}

export interface LogoNombreRequest {
  clientId: string
  /** A new Turnstile token: each request spends one */
  turnstileToken: string
  /** brandbook.logo exactly as /generate answered it: the texts come from here, not from the body */
  logo: Logo
  /** The logo_token /generate answered with that logo */
  logo_token: string
  /** Id in TYPE_PAIRS whose headline font draws the name and the seal (the board's `fonts.display`) */
  par_titular: number
  /** Id in TYPE_PAIRS whose text font draws the tagline (the board's `fonts.text`) */
  par_texto: number
}

/** What POST /logo-nombre answers. remaining and resetAt are the quota of this endpoint, not the logo or the text one */
export interface LogoNombreResponse extends QuotaInfo {
  nombre: NombreContornos
  tagline: NombreContornos
  /** The brand name for the seal (top arc): the headline font in mayusculas-amplio, always (Nacho, 30/11) */
  sello_nombre: NombreContornos
  /** The seal text (bottom arc), also in mayusculas-amplio */
  sello: NombreContornos
}

export type AiErrorCode =
  | 'invalid_params'
  | 'logo_token_invalid'
  | 'origin_not_allowed'
  | 'not_found'
  | 'method_not_allowed'
  | 'missing_key'
  | 'missing_config'
  | 'ai_invalid_output'
  | 'ai_unavailable'
  | 'captcha_failed'
  | 'quota_exceeded'
  | 'global_limit'

/** The quota fields are missing only when it can't be known: no valid clientId, or the Worker misconfigured or failing */
export interface AiErrorBody extends Partial<QuotaInfo> {
  error: {
    code: AiErrorCode
    message: string
    /** HTTP status Gemini answered with, when the error came from Gemini */
    upstreamStatus?: number
  }
}
