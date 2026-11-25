"""W6, paso 6: version chica engrosada (D28.3), solo para 16 y 32 px. La grande no se toca.

    versiones(svg_grande) -> {"grande": svg_grande (el mismo objeto), "16": {...}, "32": {...}}

Port de afterhours-ai/scripts/l0_trazo.py (L0, paso 7; L0 no se toca): ancho_contorno, engrosar, svg_a_lado y medir,
con los mismos numeros. La paridad con resultados/l0/trazo/svg.jsonl la prueba afterhours-ai/tests/test_w6_chica.py.

Formato de la chica (plan de W6, seccion 10): desde el SVG editable grande (editable.py), w = ancho_contorno(trazo, lado
largo, lado) medido sobre el render de la grande; los paths con stroke del mismo color, stroke-width = w (2 decimales) y
uniones y puntas redondeadas; se corre a la caja del engrosado medida en su render (desplazamiento entero, en px de la
grande): viewBox "0 0 ancho alto" de esa caja y width/height con el lado largo en `lado` px. data-ah-tamano="chico",
mismo caso, dHash y textura. El trazo se mide sobre la chica como en trazo.md: trazo en px x lado / lado largo.
"""

import re

from . import editable as E
from . import procesar as P

LADOS_CHICA = (16, 32)   # D28.3: solo la version chica, de 16 a 32 px
OBJETIVO_PX = 1.0
LADO_16 = 16


# ----- Port de l0_trazo.py (mismos numeros). ----- #
def ancho_contorno(trazo_px, lado_largo, lado=LADO_16, objetivo=OBJETIVO_PX):
    """Ancho del contorno que lleva el trazo estimado a `objetivo` px cuando el lado largo se dibuja a `lado` px.
    Con el contorno el trazo pasa a T + w y el lado largo a L + w: (T + w) * lado / (L + w) = objetivo."""
    w = (objetivo * lado_largo / lado - trazo_px) / (1 - objetivo / lado)
    return max(0.0, w)


def engrosar(svg_text, w, color="#000000"):
    """El mismo SVG con un contorno de ancho w en cada path (uniones y puntas redondeadas). w = 0 no lo cambia."""
    if w <= 0:
        return svg_text
    paths = len(re.findall(r"<path\b", svg_text))
    nuevo, n = re.subn(r"<path\b",
                       f'<path stroke="{color}" stroke-width="{w:.3f}" stroke-linejoin="round" stroke-linecap="round"',
                       svg_text)
    if not paths or n != paths:
        raise ValueError(f"se engrosaron {n} de {paths} paths")
    return nuevo


def svg_a_lado(svg_text, bbox, lado):
    """Como procesar.svg_16, con el lado largo en `lado` px (SVG de vtracer, sin viewBox)."""
    x0, y0, x1, y1 = bbox
    ancho, alto = x1 - x0, y1 - y0
    escala = lado / max(ancho, alto)
    w, h = max(1, round(ancho * escala)), max(1, round(alto * escala))
    nuevo, n = re.subn(r'(<svg\b[^>]*?) width="[^"]*" height="[^"]*"',
                       rf'\1 width="{w}" height="{h}" viewBox="{x0} {y0} {ancho} {alto}"', svg_text, count=1)
    if n != 1:
        raise ValueError("el SVG no tiene la cabecera esperada de vtracer (width y height)")
    return nuevo


def medir(svg_text):
    """(medidas del paso 4 de L0, mascara) del SVG de vtracer renderizado a su tamano, mas agujeros >= MOTA_PX y
    pixeles solidos a 16 px."""
    mask = P.mascara(P.render(svg_text))
    m = P.medir_mascara(mask)
    m["agujeros"] = sum(1 for a in P.agujeros(mask) if a >= P.MOTA_PX)
    if m["bbox_vector"]:
        m["px_solidos_16"] = int(P.mascara(P.render(svg_a_lado(svg_text, m["bbox_vector"], LADO_16))).sum())
    return m, mask


# ----- Version chica del SVG editable. ----- #
def leer_grande(svg):
    """{ancho, alto, ds, fill, caso, dhash, textura} de un SVG editable grande con solo el grupo ah-simbolo, sin
    escalar (width y height iguales al viewBox). Otra cosa -> ValueError."""
    violaciones = E.svg_editable(svg)
    if violaciones:
        raise ValueError(f"la grande no pasa svg_editable: {violaciones}")
    raiz = E.leer_xml(svg)
    grupos = [h for h in raiz["hijos"] if h["nombre"] == "g"]
    if len(grupos) != 1 or grupos[0]["atributos"]["id"] != "ah-simbolo":
        raise ValueError("la version chica sale del simbolo suelto (solo el grupo ah-simbolo)")
    g = grupos[0]["atributos"]
    if g["data-ah-tamano"] != "grande":
        raise ValueError("la version chica sale de la grande")
    _, _, ancho, alto = raiz["atributos"]["viewBox"].split(" ")
    if raiz["atributos"]["width"] != ancho or raiz["atributos"]["height"] != alto:
        raise ValueError("la grande tiene que estar sin escalar (width y height iguales al viewBox)")
    paths = grupos[0]["hijos"]
    fills = {p["atributos"]["fill"] for p in paths}
    if len(fills) != 1:
        raise ValueError(f"la grande tiene que tener un solo color, tiene {sorted(fills)}")
    return {"ancho": ancho, "alto": alto, "ds": [p["atributos"]["d"] for p in paths], "fill": fills.pop(),
            "caso": g["data-ah-caso"], "dhash": g["data-ah-dhash"], "textura": g["data-ah-textura"]}


def medida(svg):
    """Medidas de L0 (procesar.medir_mascara) del SVG renderizado a su tamano."""
    return P.medir_mascara(P.mascara(P.render(svg)))


def version_chica(svg_grande, lado):
    """{lado, w, trazo_antes, trazo, llega, bbox, svg} de la version chica de `lado` px (16 o 32)."""
    if lado not in LADOS_CHICA:
        raise ValueError(f"la version chica es solo de {LADOS_CHICA} px (D28.3), no de {lado}")
    g = leer_grande(svg_grande)
    datos = {"caso": g["caso"], "dhash": g["dhash"], "textura": g["textura"], "color": g["fill"], "tamano": "chico"}
    m0 = medida(svg_grande)
    w = ancho_contorno(m0["trazo_px"], max(m0["ancho"], m0["alto"]), lado)
    trazo = E.numero(w)
    trazo = None if trazo == "0" else trazo
    engrosado = E.armar(g["ancho"], g["alto"], g["ds"], trazo=trazo, **datos)
    x0, y0, x1, y1 = medida(engrosado)["bbox_vector"]
    if x0 == 0 or y0 == 0 or x1 == int(float(g["ancho"])) or y1 == int(float(g["alto"])):
        raise ValueError("el engrosado llega al borde del lienzo: la chica quedaria cortada")
    bw, bh = x1 - x0, y1 - y0
    escala = lado / max(bw, bh)
    ds = [E.mover_d(d, -x0, -y0) for d in g["ds"]]
    a_escala_1 = E.armar(E.numero(bw), E.numero(bh), ds, trazo=trazo, **datos)
    svg = E.armar(E.numero(bw), E.numero(bh), ds, trazo=trazo, width=E.numero(bw * escala),
                  height=E.numero(bh * escala), **datos)
    m2 = medida(a_escala_1)
    final = round(m2["trazo_16"] * lado / LADO_16, 3)
    return {"lado": lado, "w": float(trazo or 0), "trazo_antes": round(m0["trazo_16"] * lado / LADO_16, 3),
            "trazo": final, "llega": final >= OBJETIVO_PX, "bbox": [x0, y0, x1, y1], "svg": svg}


def versiones(svg_grande):
    """La grande tal cual (el mismo objeto, byte a byte) y las versiones chicas de 16 y 32 px."""
    return {"grande": svg_grande, **{str(lado): version_chica(svg_grande, lado) for lado in LADOS_CHICA}}
