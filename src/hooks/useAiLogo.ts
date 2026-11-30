/**
 * The AI logo for whoever draws the panel (Nacho): the request's state, the options, the chosen symbol in the palette's
 * color and its download. The logic is src/lib/aiLogo.ts (a store, tested without a browser); the request itself lives
 * in StudioProvider so navigating doesn't lose a logo that was already charged.
 */
import { useCallback } from 'react'
import type { LogoOption, QuotaInfo } from '../../shared/types'
import type { ArchivoLogo, EstadoGlifos, EstadoLogo, EstadoNombre, MotivoNoPuede, MotivoNoPuedeArmar, VistaLogo } from '../lib/aiLogo'
import type { LogoArmado, Variante } from '../lib/logoArmado'
import { useStudio } from './useStudio'

export interface AiLogoApi {
  /** False = the AI isn't configured: don't draw anything, the web is the classic one (D8). */
  available: boolean
  estado: EstadoLogo
  /** The brand name of the logo's brief; null = no AI proposal applied to this project. */
  marca: string | null
  /** The options of the last answer, to choose from (not saved: only the chosen one is). */
  opciones: LogoOption[]
  /** The chosen option, also after reopening a saved project. */
  elegida: LogoOption | null
  /** The logo quota (not the text one); null until /logo answers once. */
  cupo: QuotaInfo | null
  puedePedir: boolean
  motivo: MotivoNoPuede | null
  pedir: () => Promise<void>
  elegir: (indice: number) => boolean
  /** The chosen symbol painted for these palette colors. No request: recoloring is local. */
  vista: (colores: string[]) => VistaLogo | null
  /** Saves the chosen symbol, in these palette colors, as an .svg file in the editor's format. False with none chosen. */
  descargar: (colores: string[]) => boolean
  // ─── The full logo (step 12c): name, tagline and seal outlined by /logo-nombre ───
  /** The state of the request of the outlined texts: its own, apart from the options' one. */
  nombre: EstadoNombre
  /** The quota of /logo-nombre (not the logo or the text one); null until its first answer or error. */
  cupoNombre: QuotaInfo | null
  /** `ninguno`: not asked for yet. `vigentes`: for this name, tagline and the board's pairs. `desactualizados`: for others. */
  glifos: EstadoGlifos
  /** False without a chosen symbol, a live token, quota or the board's pairs; true when it already has the glyphs too. */
  puedeArmar: boolean
  motivoArmar: MotivoNoPuedeArmar | null
  /** Asks for the outlined texts (nothing if it already has them for the same texts and pairs). */
  armar: () => Promise<void>
  /** The 8 variants for these palette colors, or null without current glyphs. No request: it is local. */
  armado: (colores: string[]) => LogoArmado | null
  /** Saves the 8 variants of the full logo, in these palette colors, as .svg files. Returns how many (0 without current glyphs). */
  descargarTodo: (colores: string[]) => number
  /** Saves one of the 8 variants. False without current glyphs. */
  descargarVariante: (colores: string[], variante: Variante) => boolean
}

/** The browser saves `archivo`. Needs a DOM: the demo checks it in a real browser. */
export function guardarArchivo(archivo: ArchivoLogo): void {
  const url = URL.createObjectURL(new Blob([archivo.svg], { type: archivo.tipo }))
  const a = document.createElement('a')
  a.href = url
  a.download = archivo.nombre
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 0)
}

/** `getToken` comes from the Turnstile widget: a fresh token for each request. */
export function useAiLogo(getToken: () => Promise<string>): AiLogoApi {
  const { logo } = useStudio()
  const { snapshot } = logo

  const pedir = useCallback(() => logo.pedir(getToken), [logo, getToken])
  const descargar = useCallback(
    (colores: string[]) => {
      const archivo = logo.descarga(colores)
      if (archivo) guardarArchivo(archivo)
      return archivo !== null
    },
    [logo],
  )

  const armar = useCallback(() => logo.armar(getToken), [logo, getToken])
  const descargarTodo = useCallback(
    (colores: string[]) => {
      const archivos = logo.descargas(colores)
      for (const archivo of archivos) guardarArchivo(archivo)
      return archivos.length
    },
    [logo],
  )
  const descargarVariante = useCallback(
    (colores: string[], variante: Variante) => {
      const archivo = logo.descargas(colores).find((a) => a.variante === variante)
      if (archivo) guardarArchivo(archivo)
      return archivo !== undefined
    },
    [logo],
  )

  return {
    available: logo.available,
    estado: snapshot.estado,
    marca: snapshot.guardado?.brief.brand_name ?? null,
    opciones: snapshot.opciones,
    elegida: snapshot.guardado?.elegida ?? null,
    cupo: snapshot.cupo,
    puedePedir: snapshot.puedePedir,
    motivo: snapshot.motivo,
    pedir,
    elegir: logo.elegir,
    vista: logo.vista,
    descargar,
    nombre: snapshot.nombre,
    cupoNombre: snapshot.cupoNombre,
    glifos: snapshot.glifos,
    // without the board's pairs there is nothing to draw the texts with, whatever the store says
    puedeArmar: snapshot.puedeArmar && logo.pares !== null,
    motivoArmar: snapshot.motivoArmar,
    armar,
    armado: logo.armado,
    descargarTodo,
    descargarVariante,
  }
}
