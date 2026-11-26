/**
 * Builds the image prompt for the logo symbol from the `logo` object (W6, D28.2). The code writes the prompt, never the
 * text model. What matters goes first: the prefix (stroke, shape, detail and texture) must fit in CLIP's 77 tokens, and the
 * subject and style go to the tail, which only T5 reads (in the detailed example of the v5 prompt, CLIP cut the detail
 * phrase when it was in the tail). Phrases live in shared/ai/logo_prompt.json; their CLIP token counts are measured
 * with schnell's tokenizer in shared/ai/logo_prompt_clip.json (afterhours-ai/scripts/w6_clip_tokens.py builds the
 * same prefix in Python, and test/logo-prompt.test.mjs checks both agree).
 */
import CONFIG from '../../shared/ai/logo_prompt.json' with { type: 'json' }
import type { Logo } from '../../shared/types.ts'

export type LogoPromptInput = Pick<Logo, 'subject' | 'style' | 'stroke' | 'shape' | 'detail' | 'texture'>

export interface LogoPrompt {
  /** prefijo + ' ' + cola: what goes to the image model. */
  prompt: string
  prefijo: string
  cola: string
}

export const LOGO_PROMPT = CONFIG

function phrase(table: Record<string, string>, field: string, value: string): string {
  if (!Object.hasOwn(table, value)) throw new Error(`logo.${field}: valor desconocido '${value}'`)
  return table[value]
}

/** Trimmed and without a final period, so the template's own period is not doubled. */
function clean(field: string, value: string): string {
  const text = value.trim().replace(/[.\s]+$/, '')
  if (!text) throw new Error(`logo.${field}: esta vacio`)
  return text
}

/** One pass: a `$` or a `{…}` inside a value stays literal. Every placeholder of the template has to be known. */
export function fillTemplate(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => {
    if (!Object.hasOwn(values, key)) throw new Error(`La plantilla del logo tiene un placeholder desconocido: {${key}}`)
    return values[key]
  })
}

export function buildLogoPrompt(logo: LogoPromptInput): LogoPrompt {
  const prefijo = fillTemplate(CONFIG.prefijo, {
    stroke: phrase(CONFIG.stroke, 'stroke', logo.stroke),
    shape: phrase(CONFIG.shape, 'shape', logo.shape),
    detail: phrase(CONFIG.detail, 'detail', logo.detail),
    texture: phrase(CONFIG.texture, 'texture', logo.texture),
  })
  const cola = fillTemplate(CONFIG.cola, {
    subject: clean('subject', logo.subject),
    style: clean('style', logo.style),
  })
  const prompt = `${prefijo} ${cola}`
  if (prompt.length > CONFIG.prompt_max_chars) {
    throw new Error(`El prompt del logo mide ${prompt.length} caracteres (maximo ${CONFIG.prompt_max_chars})`)
  }
  return { prompt, prefijo, cola }
}
