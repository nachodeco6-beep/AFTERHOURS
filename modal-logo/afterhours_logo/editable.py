"""W6, paso 5: SVG limpio para el editor de W7 (plan de W6, seccion 10).

    normalizar(svg_vtracer, caso=..., dhash=..., textura=...)  -> SVG editable del simbolo suelto
    svg_editable(svg, fill=None, tope_nodos=None)              -> lista de violaciones (vacia = editable)

El normalizador solo acepta la salida de vtracer tal como la escribe (declaracion, comentario, cabecera con width y
height, paths con d, fill y translate): cualquier otra cosa es ValueError, no se adivina. Aplica el translate a las
coordenadas, escribe los numeros con 2 decimales y deja un <path> por path de vtracer (una figura por path, con los
agujeros como subpaths del mismo d) con fill-rule="evenodd" explicito.

El chequeo usa un lector XML propio y estricto (el mismo que src/lib/svgEditable.ts en la web, para que Python y TS den
el mismo veredicto) y una lista blanca: lo que no esta permitido, falla. Las reglas y los codigos estan en la seccion 10
del plan (fijados antes de correr contra L0). Python y TS leen el mismo fixture: modal-logo/tests/fixtures/svg_editable.json.

Numeros: 2 decimales, mitad lejos del cero sobre el valor binario exacto (lo mismo que toFixed(2) de JS; el round() de
Python redondea al par y no daria la misma salida), sin ceros al final y sin -0.
"""

import math
import re
from decimal import ROUND_HALF_UP, Decimal

from . import procesar as P

SVG_NS = "http://www.w3.org/2000/svg"
VERSION = "1"
VARIANTE_SIMBOLO = "simbolo"
CASOS = ("cuadrado", "ancho", "alto")
TEXTURAS = ("clean", "rough")            # D28.11 (Nacho, 25/11); L0 no tiene textura: clean
TAMANOS = ("grande", "chico")
TRATAMIENTOS = ("mayusculas-ajustado", "mayusculas-normal", "mayusculas-amplio", "minusculas-ajustado",
                "minusculas-normal", "titulo-ajustado", "titulo-normal")
GRUPOS = ("ah-simbolo", "ah-nombre", "ah-tagline", "ah-sello")
COMANDOS = "MLHVCSQTZ"
TRAZO = ("stroke", "stroke-width", "stroke-linejoin", "stroke-linecap")

ATRIBUTOS_SVG = ("xmlns", "viewBox", "width", "height", "data-ah-version", "data-ah-variante")
ATRIBUTOS_GRUPO = {
    "ah-simbolo": ("id", "data-ah-caso", "data-ah-dhash", "data-ah-textura", "data-ah-tamano"),
    "ah-nombre": ("id", "data-ah-tratamiento"),
    "ah-tagline": ("id",),
    "ah-sello": ("id",),
}
ATRIBUTOS_PATH = ("id", "d", "fill", "fill-rule")
GLIFO_EN = ("ah-nombre", "ah-sello")

WS = " \t\r\n"
NOMBRE = re.compile(r"[A-Za-z_][A-Za-z0-9_.:-]*")
DECLARACION = re.compile(r"<\?xml[ \t\r\n][^<>?]*\?>")
ENTIDAD = re.compile(r"&(?:(amp|lt|gt|quot|apos)|#([0-9]{1,7})|#x([0-9a-fA-F]{1,6}));")
ENTIDADES = {"amp": "&", "lt": "<", "gt": ">", "quot": '"', "apos": "'"}
NUM = re.compile(r"-?[0-9]+(?:\.[0-9]{1,2})?")
POSITIVO = re.compile(r"[0-9]+(?:\.[0-9]{1,2})?")
VIEWBOX = re.compile(r"0 0 ([0-9]+(?:\.[0-9]{1,2})?) ([0-9]+(?:\.[0-9]{1,2})?)")
VARIANTE = re.compile(r"[a-z-]+")
DHASH = re.compile(r"[0-9a-f]{16}")
COLOR = re.compile(r"#[0-9a-f]{6}")
COLOR_ENTRADA = re.compile(r"#[0-9A-Fa-f]{6}")
TOKEN_D = re.compile(r"[A-Za-z]|[^A-Za-z \t\r\n,]+")
SEPARADORES_D = re.compile(r"[ \t\r\n,]*")
TRADUCIR = re.compile(r"-?[0-9]+(?:\.[0-9]+)?")

VTRACER = re.compile(
    r'<\?xml version="1\.0" encoding="UTF-8"\?>[ \t\r\n]*'
    r'(?:<!-- Generator: visioncortex VTracer [0-9.]+ -->[ \t\r\n]*)?'
    r'<svg version="1\.1" xmlns="http://www\.w3\.org/2000/svg" width="([0-9]+)" height="([0-9]+)">[ \t\r\n]*'
    r'((?:<path d="[^"]*" fill="#[0-9A-Fa-f]{6}"(?: transform="translate\([^)"]*\)")?/>[ \t\r\n]*)*)'
    r'</svg>[ \t\r\n]*')
PATH_VTRACER = re.compile(r'<path d="([^"]*)" fill="(#[0-9A-Fa-f]{6})"(?: transform="translate\(([^,)"]*),([^)"]*)\)")?/>')


# ----- Numeros y d. ----- #
def numero(v):
    """v con 2 decimales, mitad lejos del cero sobre el valor exacto, sin ceros al final y sin -0."""
    if not math.isfinite(v):
        raise ValueError(f"numero no finito: {v!r}")
    texto = format(Decimal(v).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP), "f")
    if "." in texto:
        texto = texto.rstrip("0").rstrip(".")
    return "0" if texto == "-0" else texto


def mover_d(d, dx, dy):
    """El atributo d con dx sumado a las x y dy a las y, en el formato del paso 5 (`M197 19 C199.15 20.75 ... Z`).
    Solo comandos absolutos M L H V C S Q T Z; relativos o arcos -> ValueError. Valida los argumentos con contar_nodos."""
    P.contar_nodos(d)
    if P.TOKEN.sub("", d).strip(WS + ","):
        raise ValueError(f"caracteres que no son de un d en {d[:60]!r}")
    comandos, actual, i = [], None, 0
    for token in P.TOKEN.findall(d):
        if token.isalpha():
            if token not in COMANDOS:
                raise ValueError(f"comando {token} no permitido (solo absolutos, sin arcos) en {d[:60]!r}")
            actual, i = [token, []], 0
            comandos.append(actual)
            continue
        c = actual[0]
        if c in "MLCSQT":
            suma = dx if i % 2 == 0 else dy
        elif c == "H":
            suma = dx
        else:  # V (Z no tiene argumentos: contar_nodos ya lo controlo)
            suma = dy
        actual[1].append(numero(float(token) + suma))
        i += 1
    return " ".join(c + " ".join(nums) for c, nums in comandos)


def nodos_d(d):
    """Nodos de un d en el formato estricto del chequeo, o None si no lo cumple (relativos, arcos, mas de 2 decimales,
    notacion cientifica, argumentos que no cierran, no empieza con M)."""
    if SEPARADORES_D.sub("", TOKEN_D.sub("", d)):
        return None
    tokens = TOKEN_D.findall(d)
    if not tokens or tokens[0] != "M":
        return None
    nodos, comando, args = 0, None, 0
    for token in tokens + ["Z"]:
        es_letra = len(token) == 1 and ("A" <= token <= "Z" or "a" <= token <= "z")
        if not es_letra:
            if not NUM.fullmatch(token):
                return None
            args += 1
            continue
        if token not in COMANDOS:
            return None
        if comando is not None:
            n = P.ARGS_POR_COMANDO[comando]
            if n == 0:
                if args:
                    return None
            elif args == 0 or args % n:
                return None
            else:
                nodos += args // n
        comando, args = token, 0
    return nodos


# ----- Armado. ----- #
def _texto(t):
    return t.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def armar(ancho, alto, ds, *, caso, dhash, textura, color, tamano="grande", variante=VARIANTE_SIMBOLO, titulo=None,
          trazo=None, width=None, height=None):
    """El SVG editable de un simbolo: viewBox 0 0 ancho alto (texto ya formateado), un path por d (ya formateado).
    `trazo`: stroke-width (texto) de la version chica, o None. width/height: los del viewBox si no vienen."""
    if caso not in CASOS:
        raise ValueError(f"caso desconocido: {caso!r}")
    if not isinstance(dhash, str) or not DHASH.fullmatch(dhash):
        raise ValueError(f"dhash invalido: {dhash!r}")
    if textura not in TEXTURAS:
        raise ValueError(f"textura desconocida: {textura!r} (se esperaba una de {TEXTURAS})")
    if tamano not in TAMANOS:
        raise ValueError(f"tamano desconocido: {tamano!r}")
    if not isinstance(color, str) or not COLOR_ENTRADA.fullmatch(color):
        raise ValueError(f"color invalido: {color!r}")
    color = color.lower()
    lineas = [f'<svg xmlns="{SVG_NS}" viewBox="0 0 {ancho} {alto}" width="{width or ancho}" '
              f'height="{height or alto}" data-ah-version="{VERSION}" data-ah-variante="{variante}">']
    if titulo is not None:
        lineas.append(f"  <title>{_texto(titulo)}</title>")
    lineas.append(f'  <g id="ah-simbolo" data-ah-caso="{caso}" data-ah-dhash="{dhash}" data-ah-textura="{textura}" '
                  f'data-ah-tamano="{tamano}">')
    extra = "" if trazo is None else (f' stroke="{color}" stroke-width="{trazo}" stroke-linejoin="round" '
                                      'stroke-linecap="round"')
    for k, d in enumerate(ds, start=1):
        lineas.append(f'    <path id="ah-simbolo-{k:02d}" d="{d}" fill="{color}" fill-rule="evenodd"{extra}/>')
    lineas += ["  </g>", "</svg>"]
    return "\n".join(lineas) + "\n"


def leer_vtracer(svg_text):
    """(ancho, alto, [(d, fill, tx, ty)]) de un SVG con el formato exacto de vtracer. Otra cosa -> ValueError."""
    m = VTRACER.fullmatch(svg_text)
    if not m:
        raise ValueError("no es la salida de vtracer esperada (declaracion, cabecera y paths con d, fill y translate)")
    paths = []
    for p in PATH_VTRACER.finditer(m.group(3)):
        tx, ty = p.group(3), p.group(4)
        if tx is None:
            tx = ty = "0"
        if not (TRADUCIR.fullmatch(tx) and TRADUCIR.fullmatch(ty)):
            raise ValueError(f"translate invalido: ({tx},{ty})")
        paths.append((p.group(1), p.group(2), float(tx), float(ty)))
    return int(m.group(1)), int(m.group(2)), paths


def normalizar(svg_vtracer, *, caso, dhash, textura, color="#000000", titulo=None):
    """El SVG editable del simbolo (plan de W6, seccion 10) a partir de la salida de vtracer. `textura` es obligatoria
    (D28.11): clean o rough. vtracer en modo binario pinta todo en #000000; otro fill -> ValueError."""
    ancho, alto, paths = leer_vtracer(svg_vtracer)
    if not paths:
        raise ValueError("el SVG de vtracer no tiene paths")
    ds = []
    for d, fill, tx, ty in paths:
        if fill.lower() != "#000000":
            raise ValueError(f"fill {fill} en la salida de vtracer (se esperaba #000000, modo binario)")
        ds.append(mover_d(d, tx, ty))
    return armar(numero(ancho), numero(alto), ds, caso=caso, dhash=dhash, textura=textura, color=color, titulo=titulo)


# ----- Lector XML estricto. ----- #
class ErrorXml(ValueError):
    pass


# Char de XML 1.0: #x9 | #xA | #xD | [#x20-#xD7FF] | [#xE000-#xFFFD] | [#x10000-#x10FFFF]. Lo demas (\x00-\x08, \x0B, \x0C,
# \x0E-\x1F, sustitutos sueltos, \uFFFE y \uFFFF) no puede estar en un documento, ni escrito ni como referencia numerica.
# Mismo chequeo que src/lib/svgEditable.ts (casos en tests/fixtures/svg_editable.json).
ILEGAL_XML = re.compile("[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\U00010000-\U0010ffff]")


def _es_char_xml(cp):
    return cp in (9, 10, 13) or 0x20 <= cp <= 0xD7FF or 0xE000 <= cp <= 0xFFFD or 0x10000 <= cp <= 0x10FFFF


def _decodificar(texto):
    partes, i = [], 0
    while True:
        j = texto.find("&", i)
        if j < 0:
            partes.append(texto[i:])
            return "".join(partes)
        partes.append(texto[i:j])
        m = ENTIDAD.match(texto, j)
        if not m:
            raise ErrorXml("entidad no permitida")
        if m.group(1):
            partes.append(ENTIDADES[m.group(1)])
        else:
            cp = int(m.group(2)) if m.group(2) else int(m.group(3), 16)
            if not _es_char_xml(cp):
                raise ErrorXml("caracter numerico invalido")
            partes.append(chr(cp))
        i = m.end()


def _saltar(t, i):
    while i < len(t) and t[i] in WS:
        i += 1
    return i


def _elemento(t, i):
    if not t.startswith("<", i):
        raise ErrorXml("se esperaba un elemento")
    m = NOMBRE.match(t, i + 1)
    if not m:
        raise ErrorXml("nombre de elemento invalido")
    nombre, i = m.group(0), m.end()
    atributos = {}
    while True:
        j = _saltar(t, i)
        if t.startswith("/>", j):
            return {"nombre": nombre, "atributos": atributos, "hijos": [], "texto": ""}, j + 2
        if t.startswith(">", j):
            i = j + 1
            break
        if j == i:
            raise ErrorXml("falta espacio antes de un atributo")
        m = NOMBRE.match(t, j)
        if not m:
            raise ErrorXml("nombre de atributo invalido")
        clave = m.group(0)
        k = _saltar(t, m.end())
        if not t.startswith("=", k):
            raise ErrorXml("atributo sin =")
        k = _saltar(t, k + 1)
        if k >= len(t) or t[k] not in "\"'":
            raise ErrorXml("atributo sin comillas")
        fin = t.find(t[k], k + 1)
        if fin < 0:
            raise ErrorXml("atributo sin cerrar")
        valor = t[k + 1:fin]
        if "<" in valor:
            raise ErrorXml("< en un atributo")
        if clave in atributos:
            raise ErrorXml("atributo repetido")
        atributos[clave] = _decodificar(valor)
        i = fin + 1
    hijos, textos = [], []
    while True:
        j = t.find("<", i)
        if j < 0:
            raise ErrorXml("elemento sin cerrar")
        textos.append(_decodificar(t[i:j]))
        if t.startswith("</", j):
            m = NOMBRE.match(t, j + 2)
            if not m or m.group(0) != nombre:
                raise ErrorXml("cierre que no corresponde")
            k = _saltar(t, m.end())
            if not t.startswith(">", k):
                raise ErrorXml("cierre mal formado")
            return {"nombre": nombre, "atributos": atributos, "hijos": hijos, "texto": "".join(textos)}, k + 1
        if t.startswith("<!", j) or t.startswith("<?", j):
            raise ErrorXml("comentario, DOCTYPE, CDATA o instruccion")
        hijo, i = _elemento(t, j)
        hijos.append(hijo)


def leer_xml(texto):
    """Arbol {nombre, atributos, hijos, texto} de un documento del subconjunto permitido, o ErrorXml."""
    if ILEGAL_XML.search(texto):
        raise ErrorXml("caracter que XML 1.0 no admite")
    i = 0
    m = DECLARACION.match(texto)
    if m:
        i = m.end()
    i = _saltar(texto, i)
    raiz, i = _elemento(texto, i)
    if _saltar(texto, i) != len(texto):
        raise ErrorXml("algo despues de la raiz")
    return raiz


# ----- Chequeo. ----- #
def _solo_espacios(texto):
    return all(c in WS for c in texto)


def _tamano_coherente(vw, vh, w, h):
    if vw >= vh:
        k = w / vw
        return abs(h - vh * k) <= 0.5
    k = h / vh
    return abs(w - vw * k) <= 0.5


def _chequear_path(p, grupo, etiqueta, tamano, v, fill, nodos_simbolo):
    a = p["atributos"]
    permitidos = set(ATRIBUTOS_PATH)
    if grupo in GLIFO_EN:
        permitidos.add("data-ah-glifo")
    if grupo == "ah-simbolo":
        permitidos.update(TRAZO)
    for clave in a:
        if clave not in permitidos:
            v.add(f"atributo:path@{clave}")
    for hijo in p["hijos"]:
        v.add(f"anidado:{hijo['nombre']}")
    if not _solo_espacios(p["texto"]):
        v.add("xml")
    if a.get("id") != etiqueta:
        v.add(f"id_path:{etiqueta}")
    color = a.get("fill")
    if color is None or not COLOR.fullmatch(color):
        v.add(f"fill:{etiqueta}")
    elif fill is not None and color != fill.lower():
        v.add(f"fill_esperado:{etiqueta}")
    regla = a.get("fill-rule")
    if grupo == "ah-simbolo":
        if regla != "evenodd":
            v.add(f"fill_rule:{etiqueta}")
    elif regla is not None and regla not in ("evenodd", "nonzero"):
        v.add(f"fill_rule:{etiqueta}")
    if grupo == "ah-simbolo":
        presentes = [k for k in TRAZO if k in a]
        if presentes:
            if tamano != "chico" or len(presentes) != len(TRAZO):
                v.add(f"trazo:{etiqueta}")
            else:
                ancho = a["stroke-width"]
                if (a["stroke"] != color or not POSITIVO.fullmatch(ancho) or float(ancho) <= 0
                        or a["stroke-linejoin"] != "round" or a["stroke-linecap"] != "round"):
                    v.add(f"trazo:{etiqueta}")
    n = nodos_d(a.get("d", ""))
    if n is None:
        v.add(f"d:{etiqueta}")
    elif grupo == "ah-simbolo":
        nodos_simbolo[0] += n


def _chequear_grupo(g, v, fill, ids, nodos_simbolo, vistos):
    a = g["atributos"]
    grupo = a.get("id")
    etiqueta_grupo = grupo if grupo is not None else "?"
    if grupo not in GRUPOS or grupo in vistos:
        v.add(f"grupo:{etiqueta_grupo}")
    vistos.add(grupo)
    tamano = None
    if grupo in ATRIBUTOS_GRUPO:
        for clave in a:
            if clave not in ATRIBUTOS_GRUPO[grupo]:
                v.add(f"atributo:g@{clave}")
        if grupo == "ah-simbolo":
            tamano = a.get("data-ah-tamano")
            dh = a.get("data-ah-dhash")
            if (a.get("data-ah-caso") not in CASOS or dh is None or not DHASH.fullmatch(dh)
                    or a.get("data-ah-textura") not in TEXTURAS or tamano not in TAMANOS):
                v.add("grupo:ah-simbolo")
        elif grupo == "ah-nombre" and a.get("data-ah-tratamiento") not in TRATAMIENTOS:
            v.add("grupo:ah-nombre")
    if not _solo_espacios(g["texto"]):
        v.add("xml")
    k = 0
    for hijo in g["hijos"]:
        if hijo["nombre"] != "path":
            v.add(f"anidado:{hijo['nombre']}" if hijo["nombre"] in ("svg", "title", "g") else f"elemento:{hijo['nombre']}")
            continue
        k += 1
        if "id" in hijo["atributos"]:
            ids.append(hijo["atributos"]["id"])
        _chequear_path(hijo, grupo, f"{etiqueta_grupo}-{k:02d}", tamano, v, fill, nodos_simbolo)
    return k


def svg_editable(svg_text, fill=None, tope_nodos=None):
    """Violaciones de las reglas de la seccion 10 del plan de W6 (ordenadas, sin repetir). Vacia = editable.
    `fill`: el color que tienen que tener todos los paths. `tope_nodos`: tope de nodos del grupo ah-simbolo."""
    try:
        raiz = leer_xml(svg_text)
    except ErrorXml:
        return ["xml"]
    if raiz["nombre"] != "svg":
        return ["raiz"]
    v = set()
    a = raiz["atributos"]
    if a.get("xmlns") != SVG_NS:
        v.add("raiz")
    for clave in a:
        if clave not in ATRIBUTOS_SVG:
            v.add(f"atributo:svg@{clave}")
    if not _solo_espacios(raiz["texto"]):
        v.add("xml")
    vb = VIEWBOX.fullmatch(a.get("viewBox", ""))
    if not vb or float(vb.group(1)) <= 0 or float(vb.group(2)) <= 0:
        v.add("viewbox")
    w, h = a.get("width"), a.get("height")
    if w is None or h is None or not POSITIVO.fullmatch(w) or not POSITIVO.fullmatch(h) or float(w) <= 0 or float(h) <= 0:
        v.add("tamano")
    elif "viewbox" not in v and not _tamano_coherente(float(vb.group(1)), float(vb.group(2)), float(w), float(h)):
        v.add("tamano")
    if a.get("data-ah-version") != VERSION:
        v.add("version")
    variante = a.get("data-ah-variante")
    if variante is None or not VARIANTE.fullmatch(variante):
        v.add("variante")

    ids, vistos, nodos_simbolo, paths = [], set(), [0], 0
    for n, hijo in enumerate(raiz["hijos"]):
        nombre = hijo["nombre"]
        if nombre == "title":
            if n != 0:
                v.add("anidado:title")
            for clave in hijo["atributos"]:
                v.add(f"atributo:title@{clave}")
            for nieto in hijo["hijos"]:
                v.add(f"anidado:{nieto['nombre']}")
        elif nombre == "g":
            if "id" in hijo["atributos"]:
                ids.append(hijo["atributos"]["id"])
            paths += _chequear_grupo(hijo, v, fill, ids, nodos_simbolo, vistos)
        elif nombre in ("svg", "path"):
            v.add(f"anidado:{nombre}")
        else:
            v.add(f"elemento:{nombre}")
    vistos_ids = set()
    for i in ids:
        if i in vistos_ids:
            v.add(f"id_repetido:{i}")
        vistos_ids.add(i)
    if tope_nodos is not None and nodos_simbolo[0] > tope_nodos:
        v.add("nodos")
    if paths == 0:
        v.add("vacio")
    return sorted(v)
