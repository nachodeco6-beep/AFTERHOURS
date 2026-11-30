"""Fuentes TrueType armadas con fontTools para los tests del paso 10 (sin red y con valores exactos).

Glifos (en milesimas de em, multiplicadas por upem / 1000 y redondeadas, como guarda glyf):
    A, V, H     cajas de 50 a 550 x 0 a 700 (alto de mayuscula 700), avance 600
    x           caja de 50 a 450 x 0 a 500 (altura de x 500), avance 500
    f, i, f_i   f 350, i 250 y la ligadura f_i 550 de avance; `liga`: sub f i by f_i
    O           dos cajas superpuestas con el mismo sentido (50-400 y 250-600): con evenodd el medio queda hueco
    space       sin contornos, avance 250
Kerning: `pos A V <kern>` en GPOS. Sin X ni z (para glifo_faltante). `ejes`: fvar sin gvar (solo rangos).
`ligaduras`: los tags (liga, clig, dlig, hlig) que reciben `sub f i by f_i`. `offsets`: {"H": (x, y)} agrega un
`pos H <x y 0 0>` (offset de GPOS que no mueve la pluma), en milesimas de em como todo lo demas.
`sin_cmap` saca caracteres del cmap; `cap_os2` y `x_os2` van a OS/2 (el respaldo del alto medido).
"""

import hashlib
import io
from pathlib import Path

from fontTools.feaLib.builder import addOpenTypeFeaturesFromString
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen

NOMBRES = [".notdef", "space", "A", "V", "H", "x", "f", "i", "f_i", "O"]
CMAP = {32: "space", ord("A"): "A", ord("V"): "V", ord("H"): "H", ord("x"): "x", ord("f"): "f", ord("i"): "i",
        ord("O"): "O"}
CAJAS = {".notdef": [(0, 0, 500, 700)], "space": [], "A": [(50, 0, 550, 700)], "V": [(50, 0, 550, 700)],
         "H": [(50, 0, 550, 700)], "x": [(50, 0, 450, 500)], "f": [(50, 0, 300, 700)], "i": [(50, 0, 200, 500)],
         "f_i": [(50, 0, 500, 700)], "O": [(50, 0, 400, 700), (250, 0, 600, 700)]}
AVANCES = {".notdef": 500, "space": 250, "A": 600, "V": 600, "H": 600, "x": 500, "f": 350, "i": 250, "f_i": 550,
           "O": 650}


def construir(upem=1000, kern=-100, ejes=None, italic_angle=0.0, sin_cmap=(), cap_os2=700, x_os2=500,
              ligaduras=("liga",), offsets=None):
    k = upem / 1000

    def u(v):
        return round(v * k)

    glifos = {}
    for n in NOMBRES:
        pen = TTGlyphPen(None)
        for x0, y0, x1, y1 in CAJAS[n]:   # sentido horario: contorno exterior de TrueType
            pen.moveTo((u(x0), u(y0)))
            pen.lineTo((u(x0), u(y1)))
            pen.lineTo((u(x1), u(y1)))
            pen.lineTo((u(x1), u(y0)))
            pen.closePath()
        glifos[n] = pen.glyph()
    fb = FontBuilder(upem, isTTF=True)
    fb.setupGlyphOrder(NOMBRES)
    fb.setupCharacterMap({c: n for c, n in CMAP.items() if chr(c) not in sin_cmap})
    fb.setupGlyf(glifos)
    glyf = fb.font["glyf"]
    fb.setupHorizontalMetrics({n: (u(AVANCES[n]), getattr(glyf[n], "xMin", 0)) for n in NOMBRES})
    fb.setupHorizontalHeader(ascent=u(800), descent=-u(200))
    fb.setupNameTable({"familyName": "Sintetica", "styleName": "Regular"})
    fb.setupOS2(sTypoAscender=u(800), sTypoDescender=-u(200), usWinAscent=u(800), usWinDescent=u(200),
                sCapHeight=u(cap_os2), sxHeight=u(x_os2))
    fb.setupPost(italicAngle=italic_angle)
    if ejes:
        fb.setupFvar(axes=[(tag, mn, df, mx, tag) for tag, (mn, df, mx) in ejes.items()], instances=[])
    posiciones = "".join(f" pos {g} <{u(x)} {u(y)} 0 0>;" for g, (x, y) in (offsets or {}).items())
    sustituciones = "".join(f"feature {tag} {{ sub f i by f_i; }} {tag};\n" for tag in ligaduras)
    addOpenTypeFeaturesFromString(fb.font, f"""languagesystem DFLT dflt;
feature kern {{ pos A V {u(kern)};{posiciones} }} kern;
{sustituciones}""")
    buf = io.BytesIO()
    fb.save(buf)
    return buf.getvalue()


def instalar(datos, directorio, *, variable=False, peso=400, ejes_pedidos=None, italica=False, familia="Sintetica",
             ruta="ofl/sintetica/Sintetica.ttf"):
    """Escribe la fuente en <directorio>/<ruta> y devuelve (clave, corte) como los del manifiesto."""
    final = Path(directorio) / ruta
    final.parent.mkdir(parents=True, exist_ok=True)
    final.write_bytes(datos)
    corte = {"familia": familia, "italica": italica, "peso": peso, "ejes": dict(ejes_pedidos or {}),
             "variable": variable, "ruta": ruta, "licencia": "OFL-1.1", "sha256": hashlib.sha256(datos).hexdigest(),
             "bytes": len(datos), "licencia_ruta": "ofl/sintetica/OFL.txt", "licencia_sha256": "0" * 64,
             "licencia_bytes": 0}
    return f"{familia}|{'italic' if italica else 'normal'}|{peso}", corte


def manifiesto_de(clave, corte, par=1):
    return {"cortes": {clave: corte}, "pares": {str(par): clave}}
