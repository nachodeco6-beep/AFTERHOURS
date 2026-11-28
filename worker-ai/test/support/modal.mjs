// SIMULATED answers of modal-logo/app.py for the /logo tests (W6, step 9): written by hand with the shape of
// servicio.procesar and servicio.opcion_publica (modal-logo/afterhours_logo/servicio.py). They are not the output of a
// model nor of /procesar. The real calls are step 12b.

export const GENERAR_URL = 'https://cuenta--afterhours-logo-fluxschnell-generar.modal.run'
export const PROCESAR_URL = 'https://cuenta--afterhours-logo-procesar.modal.run'
export const MODAL_KEY = 'wk-clave-no-real'
export const MODAL_SECRET = 'ws-secreto-no-real'
export const IMAGEN_WAI = '/9j/4AAQ-grilla-simulada-wai'
export const IMAGEN_MODAL = 'iVBORw0KGgo-grilla-simulada-modal'

const chica = (q, lado) => ({ svg: `<svg data-sim="chica-${lado}-q${q}"/>`, w_formula: 1.2, w: 1.2, pasos: 1, trazo: 1.1, llega: true, bbox: [0, 0, 10, 10] })

/** A deliverable option (descarte null), as opcion_publica returns it. */
export function entregable(q, dhash, extra = {}) {
  return {
    q,
    descarte: null,
    repetida_de: null,
    dhash,
    caso: 'cuadrado',
    textura: 'clean',
    nodos_vtracer: 120,
    simplificacion: null,
    nodos: 120,
    svg: `<svg data-sim="grande-q${q}-${dhash}"/>`,
    chica: { '16': chica(q, 16), '32': chica(q, 32) },
    ...extra,
  }
}

/** A dropped option: no svg and no chica. `dhash` is null only for sin_simbolo, as in procesar.py. */
export function descartada(q, descarte, dhash = descarte === 'sin_simbolo' ? null : 'abcdefabcdefabcd') {
  return {
    q,
    descarte,
    repetida_de: descarte === 'repetida' ? 1 : null,
    dhash,
    caso: dhash === null ? null : 'ancho',
    textura: 'clean',
    nodos_vtracer: dhash === null ? null : 200,
    simplificacion: null,
    nodos: null,
    svg: null,
    chica: null,
  }
}

/** The 200 body of /procesar. */
export function procesado(opciones, { detail = 'simple', texture = 'clean' } = {}) {
  return {
    mal_formada: false,
    detail,
    texture,
    tope_nodos: detail === 'detailed' ? null : texture === 'rough' ? 1000 : 330,
    opciones,
    entregables: opciones.filter((o) => o.descarte === null).length,
    ms: { grilla: 800.1, editable_y_chica: 3100.2 },
    versiones: { numpy: '2.5.4', pillow: '13.0.0', resvg_py: '0.5.0', vtracer: '0.6.15' },
  }
}

/** The 200 body of FluxSchnell.generar. */
export function generado(imagen = IMAGEN_MODAL, seed = 230451203) {
  return {
    imagen,
    formato: 'png',
    seed,
    steps: 4,
    clip_tokens: 61,
    clip_truncado: false,
    t5_tokens: 84,
    t5_truncado: false,
    infer_s: 2.7,
    load_s: 21.6,
  }
}

/** Distinct dHashes, far from each other (>= 16 bits apart). */
export const DH = ['0000000000000000', 'ffffffffffffffff', '00000000ffffffff', 'ffffffff00000000', '0000ffff0000ffff', 'ffff0000ffff0000', '00ff00ff00ff00ff', 'ff00ff00ff00ff00']
