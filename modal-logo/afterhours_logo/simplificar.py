"""W6, pasos 4 y 4b-2: tope de nodos en `simple` (D28.9; Nacho, 25/11).

Logos `clean` (simplificar): objetivo LOGO_TOPE_NODOS (300) con margen hasta LOGO_TOPE_MARGEN (330), e IoU >= IOU_MIN
medida con el lado largo a IOU_LADO (128 px, el tamano de uso), no al tamano del recorte.
    1. Si el trazo de vtracer tiene <= 300 nodos, se entrega tal cual (nivel 0).
    2. Si no, el recorte se vuelve a trazar con una escalera fija de niveles (cada uno mas simple que el anterior) y se
       queda con el primero que da <= 300 nodos e IoU >= IOU_MIN.
    3. Si ninguno llega a 300 (Santino, 26/11), el margen recorre en orden el original (nivel 0, IoU 1), el nivel 1, ...,
       el 6, y se queda con el primero que da <= 330 nodos e IoU >= IOU_MIN (`en_margen` True).
    4. Si tampoco, `llega` es False y no hay SVG: procesar.py lo descarta como `sobre_tope_nodos`.
La IoU que decide compara el render del SVG original con el del nivel, los dos con el mismo viewBox: la union de las
cajas de tinta de los dos (en el lienzo del recorte) con el lado largo a 128 px (Santino, 26/11). La IoU en el lienzo
del recorte (`iou_nativa`) y contra el raster (`iou_raster`) son solo datos.

Logos `rough` (sin_simplificar, D28.11): no se simplifican; tope LOGO_TOPE_ROUGH (1.000). Si pasan, `llega` False y
procesar.py los descarta como `sobre_tope_nodos`.

En `detailed` no se usa ninguno de los dos (el tope de detailed se mide en L1). Los topes, la IoU, el lado y NIVELES se
fijaron antes de correr contra L0 (plan de W6, pasos 4 y 4b-2) y no se cambian para que algo pase.

Cada nivel cambia solo filter_speckle, corner_threshold, length_threshold y splice_threshold de VTRACER_ARGS (el resto
igual, todo por posicion: vtracer 0.6.15 en 3.14 se cae con parametros por nombre) y, si la escala es < 1, traza el
recorte achicado y vuelve a la escala del recorte multiplicando las coordenadas (sin agregar `transform`).
"""

import re
import time

import numpy as np
from PIL import Image

from . import procesar as P

LOGO_TOPE_NODOS = 300   # objetivo en clean (Nacho, 25/11, D28.9): con edicion de nodos a mano, 450 era inmanejable
LOGO_TOPE_MARGEN = 330  # margen del 10 % en clean (Nacho, 25/11, D28.9): solo si ningun nivel llega a 300
LOGO_TOPE_ROUGH = 1000  # rough, sin simplificar (Nacho, 25/11, D28.9)
IOU_MIN = 0.90          # PROVISIONAL: fijado antes de correr contra L0; no se toca
IOU_LADO = 128          # px del lado largo donde se mide la IoU (Nacho, 25/11: el tamano de uso, no 1024)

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


def caja_union(*mascaras):
    """(x0, y0, x1, y1) que cubre la tinta de todas las mascaras (x1 e y1 exclusivos), o None si todas estan vacias."""
    cajas = [c for c in (P.caja(m) for m in mascaras) if c is not None]
    if not cajas:
        return None
    return (min(c[0] for c in cajas), min(c[1] for c in cajas), max(c[2] for c in cajas), max(c[3] for c in cajas))


def svg_en_caja(svg_text, caja, lado=None):
    """El mismo SVG con viewBox en `caja` (coordenadas del lienzo del recorte) y el lado largo en `lado` px."""
    lado = IOU_LADO if lado is None else lado
    x0, y0, x1, y1 = caja
    ancho, alto = x1 - x0, y1 - y0
    escala = lado / max(ancho, alto)
    w, h = max(1, round(ancho * escala)), max(1, round(alto * escala))
    nuevo, n = CABECERA.subn(rf'\1 width="{w}" height="{h}" viewBox="{x0} {y0} {ancho} {alto}"', svg_text, count=1)
    if n != 1:
        raise ValueError("el SVG no tiene la cabecera esperada de vtracer (width y height)")
    return nuevo


def iou_a_lado(svg_a, svg_b, mask_a, mask_b, lado=None):
    """IoU de los dos SVG renderizados con el mismo viewBox (la union de las cajas de tinta de `mask_a` y `mask_b`, sus
    renders en el lienzo del recorte) y el lado largo a `lado` px (IOU_LADO si no viene). None si no hay tinta."""
    caja = caja_union(mask_a, mask_b)
    if caja is None:
        return None
    a = P.mascara(P.render(svg_en_caja(svg_a, caja, lado)))
    b = P.mascara(P.render(svg_en_caja(svg_b, caja, lado)))
    return P.iou(a, b)


def _cumple(iou, iou_min):
    return iou is not None and iou >= iou_min


def simplificar(recorte, svg_original, tope=None, margen=None, iou_min=None):
    """Logos clean: {nivel, nodos_antes, nodos, iou, iou_nativa, iou_raster, llega, en_margen, svg, intentos, ms}.

    nivel 0 sin intentos: el original ya tiene <= tope nodos (mismo SVG, sin volver a trazar). Si no, se prueban los
    niveles de NIVELES en orden y se corta en el primero con nodos <= tope e IoU >= iou_min (en_margen False). Si ninguno
    llega, el margen elige el primero de [original (si nodos_antes <= margen; nivel 0, IoU 1), intentos 1..6] con
    nodos <= margen e IoU >= iou_min (en_margen True). Sin eleccion: nivel None, llega False y svg None.
    `iou` es la IoU a IOU_LADO (la que decide); `iou_nativa` (en el lienzo del recorte) e `iou_raster` (contra la tinta
    del recorte) son datos. `intentos` y `ms` miden cada nivel probado."""
    tope = LOGO_TOPE_NODOS if tope is None else tope
    margen = LOGO_TOPE_MARGEN if margen is None else margen
    iou_min = IOU_MIN if iou_min is None else iou_min
    inicio = time.perf_counter()
    antes = nodos_de(svg_original)
    salida = {"nivel": 0, "nodos_antes": antes, "nodos": antes, "iou": 1.0, "iou_nativa": 1.0, "iou_raster": None,
              "llega": True, "en_margen": False, "svg": svg_original, "intentos": [], "ms": None}
    if antes <= tope:
        salida["ms"] = round((time.perf_counter() - inicio) * 1000, 1)
        return salida
    forma = recorte.shape
    original = mascara_svg(svg_original, forma)
    raster = recorte < P.TINTA_L
    salida.update(nivel=None, nodos=None, iou=None, iou_nativa=None, llega=False, svg=None)
    trazos = {}
    for k, nivel in enumerate(NIVELES, start=1):
        t0 = time.perf_counter()
        svg = vectorizar_nivel(recorte, nivel)
        nodos = nodos_de(svg)
        mask = mascara_svg(svg, forma)
        intento = {"nivel": k, "escala": nivel[0], "nodos": nodos, "iou": iou_a_lado(svg_original, svg, original, mask),
                   "iou_nativa": P.iou(original, mask), "iou_raster": P.iou(raster, mask),
                   "ms": round((time.perf_counter() - t0) * 1000, 1)}
        salida["intentos"].append(intento)
        trazos[k] = svg
        if nodos <= tope and _cumple(intento["iou"], iou_min):
            salida.update(nivel=k, nodos=nodos, iou=intento["iou"], iou_nativa=intento["iou_nativa"],
                          iou_raster=intento["iou_raster"], llega=True, svg=svg)
            break
    else:
        if antes <= margen:
            salida.update(nivel=0, nodos=antes, iou=1.0, iou_nativa=1.0, llega=True, en_margen=True, svg=svg_original)
        else:
            for intento in salida["intentos"]:
                if intento["nodos"] <= margen and _cumple(intento["iou"], iou_min):
                    salida.update(nivel=intento["nivel"], nodos=intento["nodos"], iou=intento["iou"],
                                  iou_nativa=intento["iou_nativa"], iou_raster=intento["iou_raster"], llega=True,
                                  en_margen=True, svg=trazos[intento["nivel"]])
                    break
    salida["ms"] = round((time.perf_counter() - inicio) * 1000, 1)
    return salida


def sin_simplificar(svg_original, tope=None):
    """Logos rough (D28.11): no se vuelven a trazar. Mismas claves que simplificar(), con nivel 0 y sin intentos;
    llega si nodos <= tope (LOGO_TOPE_ROUGH si no viene). Si no llega, svg None (procesar.py: sobre_tope_nodos)."""
    tope = LOGO_TOPE_ROUGH if tope is None else tope
    inicio = time.perf_counter()
    antes = nodos_de(svg_original)
    llega = antes <= tope
    return {"nivel": 0 if llega else None, "nodos_antes": antes, "nodos": antes if llega else None,
            "iou": 1.0 if llega else None, "iou_nativa": 1.0 if llega else None, "iou_raster": None, "llega": llega,
            "en_margen": False, "svg": svg_original if llega else None, "intentos": [],
            "ms": round((time.perf_counter() - inicio) * 1000, 1)}
