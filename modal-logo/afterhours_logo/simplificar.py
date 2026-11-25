"""W6, paso 4: simplificacion de nodos en `simple` (D28.9; tope de Nacho, 25/11).

Si el trazo de vtracer pasa de LOGO_TOPE_NODOS, el recorte se vuelve a trazar con una escalera fija de niveles, cada
uno mas simple que el anterior, y se queda con el primero que da <= LOGO_TOPE_NODOS nodos y una IoU >= IOU_MIN contra el
render del SVG original (en el mismo lienzo). Si ninguno cumple, `llega` es False y no hay SVG: procesar.py lo descarta
como `sobre_tope_nodos` (Santino, 25/11, provisional hasta que se decida con Nacho). Nunca se entrega por encima del tope.

IOU_MIN y NIVELES se fijaron antes de correr contra L0 (plan de W6, paso 4) y no se cambian para que algo pase.

Cada nivel cambia solo filter_speckle, corner_threshold, length_threshold y splice_threshold de VTRACER_ARGS (el resto
igual, todo por posicion: vtracer 0.6.15 en 3.14 se cae con parametros por nombre) y, si la escala es < 1, traza el
recorte achicado y vuelve a la escala del recorte multiplicando las coordenadas (sin agregar `transform`).
"""

import re
import time

import numpy as np
from PIL import Image

from . import procesar as P

LOGO_TOPE_NODOS = 300   # Nacho, 25/11 (D28.9): con edicion de nodos a mano, 450 era inmanejable
IOU_MIN = 0.90          # PROVISIONAL: fijado antes de correr contra L0; no se toca

# (escala, filter_speckle, corner_threshold, length_threshold, splice_threshold), del mas suave al mas fuerte.
# Base de procesar.VTRACER_ARGS: (4, 60, 4.0, 45). length_threshold no pasa de 10 (rango documentado de vtracer).
NIVELES = (
    (1.0, 4, 60, 6.0, 45),
    (1.0, 4, 90, 8.0, 60),
    (1.0, 4, 120, 10.0, 90),
    (0.75, 4, 120, 10.0, 90),
    (0.5, 4, 120, 10.0, 90),
    (0.5, 8, 120, 10.0, 90),
)

CABECERA = re.compile(r'(<svg\b[^>]*?) width="(\d+)" height="(\d+)"')
TRANSLATE = re.compile(r'transform="translate\(([-+0-9.eE]+),\s*([-+0-9.eE]+)\)"')
ATRIBUTO_D = re.compile(r'\bd="([^"]*)"')


def args_de(nivel):
    """VTRACER_ARGS con los 4 parametros del nivel, en el orden de la firma."""
    _, speckle, corner, length, splice = nivel
    args = list(P.VTRACER_ARGS)
    args[3], args[6], args[7], args[9] = speckle, corner, length, splice
    return tuple(args)


def nodos_de(svg_text):
    return sum(P.contar_nodos(d) for d in P.paths_de(svg_text))


def _numero(v):
    texto = f"{v:.3f}".rstrip("0").rstrip(".")
    return "0" if texto in ("-0", "") else texto


def escalar_d(d, fx, fy):
    """El atributo `d` con las x multiplicadas por fx y las y por fy. Solo comandos sin arcos (vtracer no los usa)."""
    salida, comando, i = [], None, 0
    for token in P.TOKEN.findall(d):
        if token.isalpha():
            comando, i = token, 0
            salida.append(token)
            continue
        if comando is None:
            raise ValueError(f"numero antes del primer comando en {d[:60]!r}")
        c = comando.upper()
        if c in "MLCSQT":
            f = fx if i % 2 == 0 else fy
        elif c == "H":
            f = fx
        elif c == "V":
            f = fy
        else:
            raise ValueError(f"comando {comando} no se puede escalar en {d[:60]!r}")
        salida.append(_numero(float(token) * f))
        i += 1
    return " ".join(salida)


def escalar_svg(svg_text, ancho, alto):
    """El SVG de vtracer llevado a `ancho` x `alto`: cabecera, `d` y `translate` multiplicados (x e y por separado)."""
    m = CABECERA.search(svg_text)
    if not m:
        raise ValueError("el SVG no tiene la cabecera esperada de vtracer (width y height)")
    fx, fy = ancho / int(m.group(2)), alto / int(m.group(3))
    svg_text = CABECERA.sub(rf'\1 width="{ancho}" height="{alto}"', svg_text, count=1)
    svg_text = ATRIBUTO_D.sub(lambda x: f'd="{escalar_d(x.group(1), fx, fy)}"', svg_text)
    return TRANSLATE.sub(lambda x: f'transform="translate({_numero(float(x.group(1)) * fx)},'
                                   f'{_numero(float(x.group(2)) * fy)})"', svg_text)


def vectorizar_nivel(recorte, nivel):
    """Texto del SVG de un nivel, a la escala del recorte (array L, tinta negra sobre blanco)."""
    escala = nivel[0]
    alto, ancho = recorte.shape
    entrada = recorte
    if escala != 1.0:
        chico = Image.fromarray(recorte, "L").resize((max(1, round(ancho * escala)), max(1, round(alto * escala))),
                                                     Image.LANCZOS)
        entrada = np.where(np.array(chico) < P.TINTA_L, 0, 255).astype(np.uint8)
    svg = P.vectorizar(entrada, args_de(nivel))
    return svg if escala == 1.0 else escalar_svg(svg, ancho, alto)


def mascara_svg(svg_text, forma):
    rgba = P.render(svg_text)
    if rgba.shape[:2] != forma:
        raise ValueError(f"el render mide {rgba.shape[1]}x{rgba.shape[0]}, se esperaba {forma[1]}x{forma[0]}")
    return P.mascara(rgba)


def simplificar(recorte, svg_original, tope=None, iou_min=None):
    """{nivel, nodos_antes, nodos, iou, iou_raster, llega, svg, intentos, ms}.

    nivel 0: el original ya esta dentro del tope (mismo SVG, sin volver a trazar). nivel k (1..6): el primero de NIVELES
    con nodos <= tope e IoU >= iou_min contra el original. Sin nivel (None): ninguno cumple, llega False y svg None.
    `iou_raster` (contra la tinta del recorte) es solo un dato. `intentos` y `ms` miden cada nivel probado."""
    tope = LOGO_TOPE_NODOS if tope is None else tope
    iou_min = IOU_MIN if iou_min is None else iou_min
    inicio = time.perf_counter()
    antes = nodos_de(svg_original)
    salida = {"nivel": 0, "nodos_antes": antes, "nodos": antes, "iou": 1.0, "iou_raster": None, "llega": True,
              "svg": svg_original, "intentos": [], "ms": None}
    if antes <= tope:
        salida["ms"] = round((time.perf_counter() - inicio) * 1000, 1)
        return salida
    forma = recorte.shape
    original = mascara_svg(svg_original, forma)
    raster = recorte < P.TINTA_L
    salida.update(nivel=None, nodos=None, iou=None, llega=False, svg=None)
    for k, nivel in enumerate(NIVELES, start=1):
        t0 = time.perf_counter()
        svg = vectorizar_nivel(recorte, nivel)
        nodos = nodos_de(svg)
        mask = mascara_svg(svg, forma)
        intento = {"nivel": k, "escala": nivel[0], "nodos": nodos, "iou": P.iou(original, mask),
                   "iou_raster": P.iou(raster, mask), "ms": round((time.perf_counter() - t0) * 1000, 1)}
        salida["intentos"].append(intento)
        if nodos <= tope and intento["iou"] >= iou_min:
            salida.update(nivel=k, nodos=nodos, iou=intento["iou"], iou_raster=intento["iou_raster"], llega=True,
                          svg=svg)
            break
    salida["ms"] = round((time.perf_counter() - inicio) * 1000, 1)
    return salida
