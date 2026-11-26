"""W6, paso 3: procesamiento de una grilla de logos de 2x2 (sin modelos, determinista).

    grilla (PNG o JPEG, 1024x1024) -> 4 cuadrantes -> chequeos de raster -> recorte de la tinta -> vtracer -> medidas
    del vector -> dHash -> caso (cuadrado, ancho o alto, corte en 1,5) -> rechazo 2:1 -> descarte a <= 5 bits

Es el port de los pasos 3 y 4 de L0 (afterhours-ai/scripts/l0_recortar.py y l0_vector.py, en el repo del laboratorio),
con los mismos umbrales y el mismo codigo de medida: la paridad contra los 140 cuadrantes de L0 la prueba
afterhours-ai/tests/test_w6_procesar.py. Los scripts de L0 no se tocan; si un umbral cambia aca, esa paridad falla.
No escribe archivos fuera de carpetas temporales (vtracer solo trabaja con rutas).

vtracer 0.6.15 en Python 3.14 se cae (access violation) si recibe cualquier parametro por nombre; por posicion
funciona. Por eso VTRACER_ARGS va por posicion, en el orden de la firma de convert_image_to_svg_py.

Descarte (plan de W6, seccion 4, y Santino, 25/11), en orden q1..q4, el primer motivo que aplique:
    sin_simbolo     cuadrante vacio, todo motas, o vector sin caja
    toca_corte      el simbolo llega al corte interior de la grilla: probablemente esta cortado
    toca_borde_ext  el simbolo llega al borde exterior: probablemente esta cortado
    rechazo_2a1     la proporcion del vector pasa de 2:1
    sobre_tope_nodos  en `simple`: clean, ni la simplificacion (simplificar.py) llega a 300 nodos ni al margen de 330
                    con la IoU fijada; rough (no se simplifica), pasa de 1.000 nodos (D28.9, Nacho, 25/11)
    repetida        a <= 5 bits de dHash de una opcion ya entregable (las descartadas no sirven de referencia)
Las demas banderas de raster (gris, negro, fondo, color) se informan y no descartan.

`svg` y `vector` son el trazo de vtracer con VTRACER_ARGS (la paridad con L0). Lo que se entrega es `svg_entrega`: en
`simple` + `clean`, el SVG simplificado (el mismo si ya estaba dentro del tope o lo eligio el margen); en `simple` +
`rough`, el trazo sin tocar si tiene <= 1.000 nodos; en `detailed` (cualquier textura), el trazo sin tocar (su tope se
mide en L1). En `simple` el tope solo se aplica a las opciones que no se descartaron antes por sin_simbolo, toca_corte,
toca_borde_ext o rechazo_2a1: esas quedan con `simplificacion` y `svg_entrega` en None (no se entregan).
"""

import io
import re
import tempfile
import xml.etree.ElementTree as ET
from collections import deque
from pathlib import Path

import numpy as np
import resvg_py
import vtracer
from PIL import Image, ImageFilter

from . import simplificar as S

GRILLA_PX = 1024
CUAD_PX = GRILLA_PX // 2

# Umbrales de raster (L0, plan del 16/11; l0_recortar.py).
TINTA_L = 128            # tinta: L < 128
MARCA_L = 235            # marca: L < 235 (cualquier cosa que no sea blanco)
VACIO_FRAC = 0.001       # vacio: tinta < 0,1 % del cuadrante
MOTA_PX = 16             # componente de tinta de menos de 16 px: mota (fuera de la caja)
PROP_CASO = 1.5          # mas de 1,5: ancho o alto
PROP_RECHAZO = 2.0       # mas de 2: rechazo
CORTE_BANDA = 6          # px desde el borde del cuadrante
CORTE_MIN_PX = 20        # px de marca en la banda para decir que toca
GRIS_DIST = 3            # px (Chebyshev) desde la tinta
GRIS_FRAC = 0.10         # gris lejos de la tinta / (tinta + ese gris)
NEGRO_P5 = 64            # percentil 5 de L en la marca por encima de esto: no llega a negro
FONDO_MARCO = 4          # px del marco donde se mide el fondo
FONDO_L = 240            # mediana de L del marco por debajo: fondo no blanco
FONDO_CROMA = 20         # mediana de croma del marco por encima: fondo no blanco
COLOR_CROMA = 40         # croma de un pixel con color
COLOR_FRAC = 0.01        # fraccion de la marca con color
MARGEN = 0.08            # margen del recorte, sobre el lado largo de la caja

# Vector (L0, l0_vector.py). Orden de la firma: colormode, hierarchical, mode, filter_speckle, color_precision,
# layer_difference, corner_threshold, length_threshold, max_iterations, splice_threshold, path_precision.
VTRACER_ARGS = ("binary", "stacked", "spline", 4, 6, 16, 60, 4.0, 10, 45, 8)
RELLENO_CONTORNO = 0.25   # relleno por debajo: solo contorno
MARCO_AGUJERO = 0.5       # un solo componente y el agujero mas grande >= 50 % de la caja: marco vacio
TRAZO_16_MIN = 1.0        # trazo estimado a 16 px por debajo: se pierde
LADO_16 = 16

UMBRAL_REPETIDA = 5       # bits de dHash (de 64): a esta distancia o menos, la misma opcion (D28.5)
DETAILS = ("simple", "detailed")

SVG_NS = "http://www.w3.org/2000/svg"
ARGS_POR_COMANDO = {"M": 2, "L": 2, "H": 1, "V": 1, "C": 6, "S": 4, "Q": 4, "T": 2, "A": 7, "Z": 0}
TOKEN = re.compile(r"[MmLlHhVvCcSsQqTtAaZz]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?")


# ----- Geometria de mascaras. ----- #
def componentes(mask, ocho=True):
    """Componentes conexos de una mascara booleana, como arrays de indices planos. 8-conexo por defecto."""
    h, w = mask.shape
    flat = mask.ravel()
    visto = np.zeros(flat.shape, dtype=bool)
    if ocho:
        vecinos = ((-1, -1), (-1, 0), (-1, 1), (0, -1), (0, 1), (1, -1), (1, 0), (1, 1))
    else:
        vecinos = ((-1, 0), (0, -1), (0, 1), (1, 0))
    salida = []
    for inicio in np.flatnonzero(flat):
        if visto[inicio]:
            continue
        visto[inicio] = True
        cola, miembros = deque([int(inicio)]), []
        while cola:
            p = cola.popleft()
            miembros.append(p)
            y, x = divmod(p, w)
            for dy, dx in vecinos:
                ny, nx = y + dy, x + dx
                if 0 <= ny < h and 0 <= nx < w:
                    n = ny * w + nx
                    if flat[n] and not visto[n]:
                        visto[n] = True
                        cola.append(n)
        salida.append(np.array(miembros, dtype=np.int64))
    return salida


def dilatar(mask, radio):
    """Dilatacion cuadrada (Chebyshev) de `radio` px."""
    if radio <= 0:
        return mask.copy()
    imagen = Image.fromarray(np.where(mask, 255, 0).astype(np.uint8), "L")
    return np.array(imagen.filter(ImageFilter.MaxFilter(2 * radio + 1))) > 0


def caja(mask):
    """(x0, y0, x1, y1) con x1 e y1 exclusivos, o None si la mascara esta vacia."""
    ys, xs = np.nonzero(mask)
    if len(xs) == 0:
        return None
    return int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1


def proporcion(ancho, alto):
    """(proporcion lado largo / lado corto, caso de forma)."""
    prop = max(ancho, alto) / min(ancho, alto)
    if prop <= PROP_CASO:
        return prop, "cuadrado"
    return prop, ("ancho" if ancho > alto else "alto")


def bandas_borde(q, lado=CUAD_PX, banda=CORTE_BANDA):
    """(banda interior, banda exterior) del cuadrante q (1..4): el interior da a las lineas de corte de la grilla."""
    col, fila = (q - 1) % 2, (q - 1) // 2
    xs = np.arange(lado)[None, :]
    ys = np.arange(lado)[:, None]
    izq, der = xs < banda, xs >= lado - banda
    arr, aba = ys < banda, ys >= lado - banda
    interior = (der if col == 0 else izq) | (aba if fila == 0 else arr)
    exterior = (izq if col == 0 else der) | (arr if fila == 0 else aba)
    return np.broadcast_to(interior, (lado, lado)), np.broadcast_to(exterior, (lado, lado))


# ----- Raster: un cuadrante. ----- #
def analizar_cuadrante(rgb, q):
    """Metricas y banderas de un cuadrante RGB (array HxWx3 uint8). Devuelve (metricas, mascara de tinta conservada)."""
    rgb = np.asarray(rgb, dtype=np.uint8)
    h, w, _ = rgb.shape
    lum = np.array(Image.fromarray(rgb, "RGB").convert("L"), dtype=np.int16)
    croma = rgb.max(axis=2).astype(np.int16) - rgb.min(axis=2).astype(np.int16)
    tinta = lum < TINTA_L
    marca = lum < MARCA_L
    area = h * w
    m = {"tinta_px": int(tinta.sum()), "marca_px": int(marca.sum())}
    m["tinta_frac"] = round(m["tinta_px"] / area, 5)
    m["vacio"] = m["tinta_px"] < VACIO_FRAC * area

    grandes, motas = [], 0
    for comp in componentes(tinta):
        if len(comp) < MOTA_PX:
            motas += 1
        else:
            grandes.append(comp)
    conservada = np.zeros(area, dtype=bool)
    for comp in grandes:
        conservada[comp] = True
    conservada = conservada.reshape(h, w)
    m["componentes"], m["motas"] = len(grandes), motas
    bb = None if m["vacio"] else caja(conservada)
    m["bbox"] = list(bb) if bb else None
    if bb:
        ancho, alto = bb[2] - bb[0], bb[3] - bb[1]
        prop, caso = proporcion(ancho, alto)
        m.update(ancho=ancho, alto=alto, proporcion=round(prop, 3), caso=caso, rechazo_2a1=prop > PROP_RECHAZO)
    else:
        m.update(ancho=None, alto=None, proporcion=None, caso=None, rechazo_2a1=None)

    interior, exterior = bandas_borde(q, lado=h)
    m["corte_px"] = int((marca & interior).sum())
    m["borde_ext_px"] = int((marca & exterior).sum())
    m["toca_corte"] = m["corte_px"] >= CORTE_MIN_PX
    m["toca_borde_ext"] = m["borde_ext_px"] >= CORTE_MIN_PX

    gris = marca & ~dilatar(tinta, GRIS_DIST)
    m["gris_px"] = int(gris.sum())
    base = m["tinta_px"] + m["gris_px"]
    m["gris_frac"] = round(m["gris_px"] / base, 4) if base else None
    m["gris_borroso"] = (m["gris_frac"] > GRIS_FRAC) if base else None

    m["p5_marca"] = float(np.percentile(lum[marca], 5)) if m["marca_px"] else None
    m["no_llega_a_negro"] = (m["p5_marca"] > NEGRO_P5) if m["marca_px"] else None

    marco = np.zeros((h, w), dtype=bool)
    marco[:FONDO_MARCO, :] = marco[-FONDO_MARCO:, :] = marco[:, :FONDO_MARCO] = marco[:, -FONDO_MARCO:] = True
    m["fondo_L"] = float(np.median(lum[marco]))
    m["fondo_croma"] = float(np.median(croma[marco]))
    m["fondo_no_blanco"] = m["fondo_L"] < FONDO_L or m["fondo_croma"] > FONDO_CROMA

    m["color_frac"] = round(float((marca & (croma > COLOR_CROMA)).sum()) / m["marca_px"], 4) if m["marca_px"] else None
    m["color"] = (m["color_frac"] > COLOR_FRAC) if m["marca_px"] else None
    return m, conservada


def imagen_recorte(conservada, bbox):
    """La tinta conservada dentro de la caja, con margen, negra sobre blanco: array uint8 (modo L)."""
    x0, y0, x1, y1 = bbox
    margen = round(MARGEN * max(x1 - x0, y1 - y0))
    tinta = conservada[y0:y1, x0:x1]
    lienzo = np.full((tinta.shape[0] + 2 * margen, tinta.shape[1] + 2 * margen), 255, dtype=np.uint8)
    lienzo[margen:margen + tinta.shape[0], margen:margen + tinta.shape[1]][tinta] = 0
    return lienzo


def cuadrantes(imagen):
    """Los 4 cuadrantes RGB de una grilla de 1024x1024, en orden q1..q4 (arriba izq., arriba der., abajo izq.,
    abajo der.)."""
    rgb = np.array(imagen.convert("RGB"), dtype=np.uint8)
    if rgb.shape[:2] != (GRILLA_PX, GRILLA_PX):
        raise ValueError(f"la grilla mide {rgb.shape[1]}x{rgb.shape[0]}, se esperaba {GRILLA_PX}x{GRILLA_PX}")
    c = CUAD_PX
    return [rgb[:c, :c], rgb[:c, c:], rgb[c:, :c], rgb[c:, c:]]


# ----- Vector. ----- #
def contar_nodos(d):
    """Nodos de un atributo `d`: cada grupo de argumentos de un comando de dibujo es un nodo (los implicitos que se
    repiten tambien). Z no cuenta. Si un comando no trae un multiplo exacto de sus argumentos, ValueError."""
    tokens = TOKEN.findall(d)
    nodos, comando, args = 0, None, 0

    def cerrar():
        if comando is None:
            return 0
        n = ARGS_POR_COMANDO[comando.upper()]
        if n == 0:
            if args:
                raise ValueError(f"Z con argumentos en {d[:60]!r}")
            return 0
        if args == 0 or args % n:
            raise ValueError(f"{comando} con {args} argumentos en {d[:60]!r}")
        return args // n

    for token in tokens:
        if token.isalpha():
            nodos += cerrar()
            comando, args = token, 0
        else:
            if comando is None:
                raise ValueError(f"número antes del primer comando en {d[:60]!r}")
            args += 1
    nodos += cerrar()
    return nodos


def paths_de(svg_text):
    raiz = ET.fromstring(svg_text)
    return [p.get("d", "") for p in raiz.iter(f"{{{SVG_NS}}}path")]


def vectorizar(recorte, args=None):
    """vtracer sobre el recorte (array L); devuelve el texto del SVG. Como en L0: la imagen pasa a RGB en un PNG.
    `args`: los 11 de la firma, por posicion (VTRACER_ARGS si no vienen; los niveles del paso 4 traen otros)."""
    args = VTRACER_ARGS if args is None else args
    with tempfile.TemporaryDirectory() as tmp:
        entrada, salida = Path(tmp) / "entrada.png", Path(tmp) / "salida.svg"
        Image.fromarray(recorte, "L").convert("RGB").save(entrada)
        vtracer.convert_image_to_svg_py(str(entrada), str(salida), *args)
        return salida.read_text(encoding="utf-8")


def render(svg_text):
    """RGBA del SVG a su tamaño, como array."""
    png = resvg_py.svg_to_bytes(svg_string=svg_text)
    with Image.open(io.BytesIO(bytes(png))) as imagen:
        return np.array(imagen.convert("RGBA"))


def mascara(rgba):
    return rgba[..., 3] >= 128


def svg_16(svg_text, bbox):
    """El mismo SVG con viewBox en la caja del simbolo y el lado largo en 16 px."""
    x0, y0, x1, y1 = bbox
    ancho, alto = x1 - x0, y1 - y0
    escala = LADO_16 / max(ancho, alto)
    w16, h16 = max(1, round(ancho * escala)), max(1, round(alto * escala))
    nuevo, n = re.subn(r'(<svg\b[^>]*?) width="[^"]*" height="[^"]*"',
                       rf'\1 width="{w16}" height="{h16}" viewBox="{x0} {y0} {ancho} {alto}"', svg_text, count=1)
    if n != 1:
        raise ValueError("el SVG no tiene la cabecera esperada de vtracer (width y height)")
    return nuevo


def agujeros(mask):
    """Areas de los agujeros: fondo (4-conexo) que no toca el borde."""
    h, w = mask.shape
    areas = []
    for comp in componentes(~mask, ocho=False):
        ys, xs = np.divmod(comp, w)
        if ys.min() == 0 or xs.min() == 0 or ys.max() == h - 1 or xs.max() == w - 1:
            continue
        areas.append(len(comp))
    return areas


def perimetro(mask):
    """Pixeles de la mascara con algun vecino 4-conexo fuera (el borde de la imagen cuenta como fuera)."""
    p = np.pad(mask, 1, constant_values=False)
    interior = p[1:-1, 1:-1] & p[:-2, 1:-1] & p[2:, 1:-1] & p[1:-1, :-2] & p[1:-1, 2:]
    return int((mask & ~interior).sum())


def medir_mascara(mask):
    """Caja, proporcion, caso, rechazo, componentes, relleno, agujeros y trazo de una mascara de tinta. Las motas
    (componentes de menos de MOTA_PX) quedan fuera de todo."""
    m = {}
    h, w = mask.shape
    conservada = np.zeros(h * w, dtype=bool)
    comps = 0
    for comp in componentes(mask):
        if len(comp) >= MOTA_PX:
            conservada[comp] = True
            comps += 1
    mask = conservada.reshape(h, w)
    area = int(mask.sum())
    bb = caja(mask)
    m["vector_px"] = area
    m["bbox_vector"] = list(bb) if bb else None
    if not bb:
        return {**m, "ancho": None, "alto": None, "proporcion": None, "caso": None, "rechazo_2a1": None,
                "componentes": 0, "relleno": None, "agujero_max_frac": None, "solo_contorno": None,
                "marco_vacio": None, "trazo_px": None, "trazo_16": None, "trazo_16_fino": None}
    ancho, alto = bb[2] - bb[0], bb[3] - bb[1]
    prop, caso = proporcion(ancho, alto)
    huecos = agujeros(mask)
    relleno = area / (area + sum(huecos))
    agujero_max = (max(huecos) if huecos else 0) / (ancho * alto)
    trazo = 2 * area / perimetro(mask)
    trazo_16 = trazo * LADO_16 / max(ancho, alto)
    m.update(ancho=ancho, alto=alto, proporcion=round(prop, 3), caso=caso, rechazo_2a1=prop > PROP_RECHAZO,
             componentes=comps, relleno=round(relleno, 4), agujero_max_frac=round(agujero_max, 4),
             solo_contorno=relleno < RELLENO_CONTORNO, marco_vacio=comps == 1 and agujero_max >= MARCO_AGUJERO,
             trazo_px=round(trazo, 2), trazo_16=round(trazo_16, 3), trazo_16_fino=trazo_16 < TRAZO_16_MIN)
    return m


def iou(a, b):
    union = int((a | b).sum())
    return round(int((a & b).sum()) / union, 4) if union else None


def dhash(gris):
    """dHash de 64 bits de una imagen en grises (array): se lleva a un cuadrado con blanco, se reduce a 9x8 y cada
    bit dice si un pixel es mas claro que el de su izquierda."""
    gris = np.asarray(gris, dtype=np.uint8)
    h, w = gris.shape
    lado = max(h, w)
    lienzo = np.full((lado, lado), 255, dtype=np.uint8)
    lienzo[(lado - h) // 2:(lado - h) // 2 + h, (lado - w) // 2:(lado - w) // 2 + w] = gris
    chico = np.array(Image.fromarray(lienzo, "L").resize((9, 8), Image.LANCZOS), dtype=np.int16)
    bits = (chico[:, 1:] > chico[:, :-1]).ravel()
    return int("".join("1" if b else "0" for b in bits), 2)


def hamming(a, b):
    return bin(a ^ b).count("1")


def medir_simbolo(recorte):
    """(svg, medidas del vector y huella) de un recorte (array L)."""
    raster = recorte < TINTA_L
    svg = vectorizar(recorte)
    ds = paths_de(svg)
    rgba = render(svg)
    if rgba.shape[:2] != raster.shape:
        raise ValueError(f"el render mide {rgba.shape[1]}x{rgba.shape[0]} y el recorte {raster.shape[1]}x{raster.shape[0]}")
    mask = mascara(rgba)
    m = {"paths": len(ds), "nodos": sum(contar_nodos(d) for d in ds), **medir_mascara(mask),
         "fidelidad_iou": iou(raster, mask), "dhash": f"{dhash(recorte):016x}", "px_solidos_16": None, "tam_16": None}
    if m["bbox_vector"]:
        rgba16 = render(svg_16(svg, m["bbox_vector"]))
        m["px_solidos_16"] = int(mascara(rgba16).sum())
        m["tam_16"] = [int(rgba16.shape[1]), int(rgba16.shape[0])]
    return svg, m


# ----- Una grilla. ----- #
def procesar_cuadrante(rgb, q):
    """Una opcion: raster, recorte, SVG, medidas y huella. Sin simbolo: sin recorte, SVG, vector ni dHash. La
    simplificacion de nodos (paso 4) se hace despues, en simplificar_opciones."""
    raster, conservada = analizar_cuadrante(rgb, q)
    opcion = {"q": q, "sin_simbolo": raster["bbox"] is None, "raster": raster, "recorte": None, "svg": None,
              "vector": None, "dhash": None, "simplificacion": None, "svg_entrega": None}
    if raster["bbox"]:
        recorte = imagen_recorte(conservada, raster["bbox"])
        svg, vector = medir_simbolo(recorte)
        opcion.update(recorte=recorte, svg=svg, vector=vector, dhash=vector["dhash"], svg_entrega=svg)
    return opcion


def simplificar_opciones(opciones, texture):
    """Pasos 4 y 4b-2, en `simple`: aplica el tope de nodos (en el lugar) solo a las opciones sin un motivo de descarte
    previo; las otras no se entregan y quedan sin simplificacion ni svg_entrega. `clean`: simplificar (objetivo 300,
    margen 330, IoU a 128 px). `rough`: sin_simplificar (no se vuelve a trazar; tope 1.000)."""
    for opcion in opciones:
        if motivo_descarte(opcion) is None:
            if texture == "rough":
                simple = S.sin_simplificar(opcion["svg"])
            else:
                simple = S.simplificar(opcion["recorte"], opcion["svg"])
            opcion.update(simplificacion=simple, svg_entrega=simple["svg"])
        else:
            opcion["svg_entrega"] = None


def motivo_descarte(opcion):
    """El primer motivo de descarte propio de la opcion (sin mirar las otras), o None."""
    if opcion["sin_simbolo"] or opcion["vector"]["bbox_vector"] is None:
        return "sin_simbolo"
    if opcion["raster"]["toca_corte"]:
        return "toca_corte"
    if opcion["raster"]["toca_borde_ext"]:
        return "toca_borde_ext"
    if opcion["vector"]["rechazo_2a1"]:
        return "rechazo_2a1"
    simple = opcion.get("simplificacion")
    if simple is not None and not simple["llega"]:
        return "sobre_tope_nodos"
    return None


def descartar_repetidas(opciones, umbral=UMBRAL_REPETIDA):
    """Copias de las opciones, en el mismo orden, con `descarte` (None = entregable) y `repetida_de` (q de la
    entregable a <= umbral bits). Solo las entregables sirven de referencia."""
    entregables, salida = [], []
    for opcion in opciones:
        opcion = {**opcion, "descarte": motivo_descarte(opcion), "repetida_de": None}
        if opcion["descarte"] is None:
            huella = int(opcion["dhash"], 16)
            for previa in entregables:
                if hamming(huella, int(previa["dhash"], 16)) <= umbral:
                    opcion.update(descarte="repetida", repetida_de=previa["q"])
                    break
            else:
                entregables.append(opcion)
        salida.append(opcion)
    return salida


def procesar_grilla(datos, detail, texture):
    """Bytes de una grilla (PNG o JPEG, 1024x1024), y el `detail` y el `texture` del logo -> {"mal_formada",
    "opciones": 4, con su descarte}.

    `mal_formada`: algun cuadrante vacio o que toca el corte (como en L0). Cada opcion lleva `textura` = el `texture`
    del logo (D28.11): es la que el paso 7 le pasa a editable.normalizar (data-ah-textura). L0 va con "clean"."""
    from .editable import TEXTURAS  # editable importa este modulo: aca, no arriba

    if detail not in DETAILS:
        raise ValueError(f"detail desconocido: {detail!r} (se esperaba uno de {DETAILS})")
    if texture not in TEXTURAS:
        raise ValueError(f"texture desconocida: {texture!r} (se esperaba una de {TEXTURAS})")
    with Image.open(io.BytesIO(datos)) as imagen:
        partes = cuadrantes(imagen)
    opciones = [procesar_cuadrante(rgb, q) for q, rgb in enumerate(partes, start=1)]
    if detail == "simple":
        simplificar_opciones(opciones, texture)
    mal = any(o["raster"]["vacio"] or o["raster"]["toca_corte"] for o in opciones)
    return {"mal_formada": mal, "opciones": [{**o, "textura": texture} for o in descartar_repetidas(opciones)]}
