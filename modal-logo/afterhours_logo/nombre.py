"""W6, paso 10: lo que hace POST /nombre (funcion de CPU de modal-logo/app.py): el nombre de la marca en contornos, con
la titular del par, el kerning de la fuente y el espaciado de `tratamiento_texto`. Sin modal ni fastapi.

    cuerpo {"par": int, "texto": str, "tratamiento": uno de los 7 de P8}
      -> texto: NFC, trim, 1 a 40 caracteres, sin caracteres de control ni de formato invisible (Cc y Cf)
      -> MAYUSCULAS / minusculas / Titulo segun el tratamiento (y otra vez el tope de 40: la caja puede alargar)
      -> HarfBuzz con la fuente del par (fuentes.py): kern siempre; con espaciado != 0, sin liga/clig/dlig/hlig (CSS)
      -> espaciado entre clusters: los glifos del cluster k se corren k * tracking (n clusters suman (n - 1) * tracking);
         una letra y sus marcas combinantes son un solo cluster
      -> un `d` por glifo en 1000 unidades por em, y hacia abajo, linea de base en y = 0, x = 0 al inicio

Espaciado (V5-N, Nacho, 25/11; PROVISIONAL): ajustado -0,02 em, normal 0, amplio +0,12 em. Paridad con
shared/ai/logo_plantillas.json (paso 11) en tests/test_armado.py.

Titulo (Santino, 28/11 y 29/11; PROVISIONAL hasta Nacho): por palabra, separada por espacios Unicode (el duro tambien) o
guiones, la primera letra en titlecase Unicode (ß -> Ss, ﬁ -> Fi) y el resto como vino; si el nombre entero esta en
mayusculas (la ß no cuenta como minuscula), primera en titlecase y resto minuscula. El apostrofo no separa.

fill-rule nonzero: las fuentes variables tienen contornos superpuestos y evenodd los ahuecaria.

Errores del pedido (ErrorPedido -> 400), ademas de los de pedidos.py:
    par             el par no esta en el manifiesto
    tratamiento     fuera de los 7
    texto_vacio     vacio despues del trim
    texto_largo     mas de MAX_TEXTO caracteres despues del trim, o despues de aplicar la caja
    texto_control   un caracter de control o de formato invisible (categorias Cc y Cf)
    glifo_faltante  la fuente no tiene algun caracter del texto ya transformado; los caracteres van en `faltan`, no en
                    `detalle` (el texto del usuario no se repite en mensajes)
Una fuente que no se puede usar (fuentes.FuenteNoDisponible) es un error nuestro: se lanza (500).
"""

import importlib.metadata
import re
import time
import unicodedata

import uharfbuzz as hb
from fontTools.pens.basePen import BasePen

from . import editable as E
from . import fuentes as F
from .pedidos import ErrorPedido, campos_exactos, leer_json

CAMPOS_NOMBRE = ("par", "texto", "tratamiento")
OPCIONALES_NOMBRE = ("rol",)
MAX_CUERPO_NOMBRE = 4096
MAX_TEXTO = 40   # como logo.brand_name en el schema
UNIDADES_EM = 1000
ESPACIADO_EM = {"ajustado": -0.02, "normal": 0.0, "amplio": 0.12}   # V5-N, PROVISIONAL
CAJAS = ("mayusculas", "minusculas", "titulo")
COMO_VIENE = "como_viene"   # rol "texto" sin tratamiento: el texto tal cual y espaciado normal (plan_W6.md, seccion 13)
SIN_LIGADURAS = ("liga", "clig", "dlig", "hlig")
SEPARADORES = re.compile(r"([\s-]+)")   # espacio Unicode (incluye el duro) y guion: separan palabras en Titulo
FILL_RULE = "nonzero"
PAQUETES = ("fonttools", "uharfbuzz")


# ----- Texto y tratamiento. ----- #
def partes_tratamiento(tratamiento):
    """'mayusculas-amplio' -> ('mayusculas', 0.12)."""
    if tratamiento not in E.TRATAMIENTOS:
        raise ValueError(f"tratamiento desconocido: {tratamiento!r}")
    caja, espaciado = tratamiento.split("-")
    if caja not in CAJAS:
        raise ValueError(f"caja desconocida: {caja!r}")
    return caja, ESPACIADO_EM[espaciado]


def titulo(texto, minusculas_en_medio=()):
    """Titlecase por palabra. `minusculas_en_medio` (manifiesto.json, regla_titulo; PROVISIONAL hasta Nacho): palabras
    que, si no son la primera, quedan en minusculas ("Quique y Gaspar"). Vacia = toda palabra con su mayuscula."""
    menores = {m.lower() for m in minusculas_en_medio}
    # la ß no tiene mayuscula de una letra (upper() da SS): no cuenta como minuscula para "todo en mayusculas"
    sin_eszett = texto.replace("ß", "")
    todo_mayusculas = sin_eszett == sin_eszett.upper() and texto != texto.lower()

    primera = next((i for i, p in enumerate(SEPARADORES.split(texto)) if i % 2 == 0 and p), None)

    def palabra(p, k):
        if k != primera and p.lower() in menores:
            return p.lower()
        for i, c in enumerate(p):
            if c.isalpha():
                resto = p[i + 1:]
                return p[:i] + c.title() + (resto.lower() if todo_mayusculas else resto)
        return p

    # split con grupo: [palabra, separador, palabra, ...]; los separadores quedan tal cual
    return "".join(palabra(p, i) if i % 2 == 0 else p for i, p in enumerate(SEPARADORES.split(texto)))


def aplicar_caja(texto, caja, minusculas_en_medio=()):
    if caja == COMO_VIENE:
        return texto
    if caja == "mayusculas":
        return texto.upper()
    if caja == "minusculas":
        return texto.lower()
    if caja == "titulo":
        return titulo(texto, minusculas_en_medio)
    raise ValueError(f"caja desconocida: {caja!r}")


def leer_texto(valor):
    """El texto del pedido: NFC, sin caracteres de control (antes del trim), trim y de 1 a MAX_TEXTO caracteres."""
    texto = unicodedata.normalize("NFC", valor)
    if any(unicodedata.category(c) in ("Cc", "Cf") for c in texto):
        raise ErrorPedido("texto_control", "el texto tiene caracteres de control o de formato invisible")
    texto = texto.strip()
    if not texto:
        raise ErrorPedido("texto_vacio", "el texto esta vacio")
    if len(texto) > MAX_TEXTO:
        raise ErrorPedido("texto_largo", f"el texto mide {len(texto)} caracteres (maximo {MAX_TEXTO})")
    return texto


def leer_rol(obj):
    """El rol del pedido; None si no vino (cuenta como "titular" y la respuesta no lleva `rol`, como hasta el paso 12b).
    Un valor que no es texto o que no es uno de F.ROLES es 400."""
    if "rol" not in obj:
        return None
    if not isinstance(obj["rol"], str):
        raise ErrorPedido("tipo:rol", f"rol tiene que ser texto, llego {type(obj['rol']).__name__}")
    if obj["rol"] not in F.ROLES:
        raise ErrorPedido("rol", f"rol desconocido {obj['rol']!r} (se esperaba uno de {list(F.ROLES)})")
    return obj["rol"]


def leer_nombre(obj, manifiesto):
    """{"par", "texto", "tratamiento", "rol"?} -> (par, clave, corte, texto, tratamiento, rol). `rol` "titular" (o sin
    rol) pide el tratamiento; con "texto" el tratamiento es opcional y, sin el, la caja es "como viene"
    (tratamiento None)."""
    rol = leer_rol(obj)
    requeridos = CAMPOS_NOMBRE[:2] if rol == "texto" else CAMPOS_NOMBRE
    campos_exactos(obj, requeridos, tuple(c for c in (*CAMPOS_NOMBRE, *OPCIONALES_NOMBRE) if c not in requeridos))
    if not isinstance(obj["par"], int) or isinstance(obj["par"], bool):
        raise ErrorPedido("tipo:par", f"par tiene que ser un entero, llego {type(obj['par']).__name__}")
    tratamiento = obj.get("tratamiento")
    for campo in ("texto", "tratamiento"):
        if campo in obj and not isinstance(obj[campo], str):
            raise ErrorPedido(f"tipo:{campo}", f"{campo} tiene que ser texto, llego {type(obj[campo]).__name__}")
    hallado = F.corte_de_par(manifiesto, obj["par"], rol or "titular")
    if hallado is None:
        raise ErrorPedido("par", f"el par {obj['par']} no esta en el catalogo")
    if tratamiento is not None and tratamiento not in E.TRATAMIENTOS:
        raise ErrorPedido("tratamiento", f"tratamiento desconocido {tratamiento!r} "
                                         f"(se esperaba uno de {list(E.TRATAMIENTOS)})")
    return obj["par"], hallado[0], hallado[1], leer_texto(obj["texto"]), tratamiento, rol


def leer_regla_titulo(manifiesto):
    """Las palabras que quedan en minusculas en el medio de un Titulo (manifiesto.json, regla_titulo). Sin la clave:
    ninguna (lo de hoy). Una regla mal armada es un error nuestro, no del pedido."""
    if "regla_titulo" not in manifiesto:
        return ()
    regla = manifiesto["regla_titulo"]
    palabras = regla.get("minusculas_en_medio") if isinstance(regla, dict) else None
    if not isinstance(palabras, list) or not all(isinstance(p, str) for p in palabras):
        raise F.FuenteNoDisponible(f"regla_titulo del manifiesto mal armada: {regla!r}")
    return tuple(palabras)


# ----- Contornos. ----- #
class _PenD(BasePen):
    """Un glifo de HarfBuzz (unidades de la fuente, y hacia arriba) a un `d` en el formato del paso 5: escala s, y
    invertida, corrido a (x0, y0) en unidades de salida; solo M L Q C Z absolutos y 2 decimales. HarfBuzz cierra cada
    contorno con una recta al punto de inicio: esa recta se saca (Z ya cierra), para que el editor no vea dos nodos en
    el mismo lugar."""

    def __init__(self, s, x0, y0):
        super().__init__(None)
        self.s, self.x0, self.y0 = s, x0, y0
        self.partes = []
        self.inicio = None

    def _xy(self, *puntos):
        return " ".join(f"{E.numero(x * self.s + self.x0)} {E.numero(self.y0 - y * self.s)}" for x, y in puntos)

    def _moveTo(self, p):
        self.inicio = self._xy(p)
        self.partes.append("M" + self.inicio)

    def _lineTo(self, p):
        self.partes.append("L" + self._xy(p))

    def _curveToOne(self, p1, p2, p3):
        self.partes.append("C" + self._xy(p1, p2, p3))

    def _qCurveToOne(self, p1, p2):
        self.partes.append("Q" + self._xy(p1, p2))

    def _closePath(self):
        if self.partes and self.partes[-1] == "L" + self.inicio:
            self.partes.pop()
        self.partes.append("Z")

    def _endPath(self):
        raise ValueError("contorno abierto en un glifo")


def dibujar(fuente, gid, x0, y0):
    """El `d` del glifo con su origen en (x0, y0) de salida, o None si no tiene contornos (un espacio)."""
    pen = _PenD(UNIDADES_EM / fuente.upem, x0, y0)
    fuente.hb_font.draw_glyph_with_pen(gid, pen)
    return " ".join(pen.partes) or None


def dar_forma(fuente, texto, espaciado_em):
    """HarfBuzz sobre el texto ya transformado. [(gid, cluster, x_advance, x_offset, y_offset)] en unidades de la
    fuente; ErrorPedido glifo_faltante si alguno es .notdef (con el cluster entero en `faltan`)."""
    buf = hb.Buffer()
    buf.add_codepoints([ord(c) for c in texto])
    buf.guess_segment_properties()
    buf.direction = "ltr"
    features = {"kern": True}
    if espaciado_em:
        features.update({f: False for f in SIN_LIGADURAS})
    hb.shape(fuente.hb_font, buf, features)
    glifos = [(i.codepoint, i.cluster, p.x_advance, p.x_offset, p.y_offset)
              for i, p in zip(buf.glyph_infos, buf.glyph_positions)]
    inicios = sorted({c for _, c, *_ in glifos})   # donde empieza cada cluster; el siguiente marca donde termina
    fin = {c: (inicios[i + 1] if i + 1 < len(inicios) else len(texto)) for i, c in enumerate(inicios)}
    faltan = sorted({texto[c:fin[c]] for g, c, *_ in glifos if g == 0})
    if faltan:
        raise ErrorPedido("glifo_faltante", f"la fuente {fuente.corte['familia']} no tiene {len(faltan)} de los "
                                            f"caracteres del texto", {"faltan": faltan})
    return glifos


def posiciones(fuente, glifos, espaciado_em):
    """(xs, avance) sin redondear, en unidades de salida: x_i = (pluma_i + x_offset_i) * s + k_i * tracking y
    avance = pluma_final * s + (n - 1) * tracking, con k_i el indice del cluster del glifo i y n la cantidad de
    clusters. Los glifos de un mismo cluster (una letra y sus marcas combinantes) se espacian como uno solo."""
    s = UNIDADES_EM / fuente.upem
    tracking = espaciado_em * UNIDADES_EM
    clusters = {}
    xs, pluma = [], 0
    for _, cluster, x_advance, x_offset, _ in glifos:
        k = clusters.setdefault(cluster, len(clusters))
        xs.append((pluma + x_offset) * s + k * tracking)
        pluma += x_advance
    return xs, pluma * s + (len(clusters) - 1) * tracking


def _r(v):
    return float(E.numero(v))


def _alto(fuente, caracter, respaldo):
    gid = fuente.hb_font.get_nominal_glyph(ord(caracter))
    if gid:
        return fuente.hb_font.get_glyph_extents(gid).y_bearing * UNIDADES_EM / fuente.upem
    return respaldo * UNIDADES_EM / fuente.upem if respaldo > 0 else None


def contornos(fuente, texto, espaciado_em):
    """Glifos y metricas del texto (ya transformado) con la fuente."""
    s = UNIDADES_EM / fuente.upem
    glifos = dar_forma(fuente, texto, espaciado_em)
    xs, avance = posiciones(fuente, glifos, espaciado_em)
    finales = sorted({c for _, c, *_ in glifos}) + [len(texto)]
    salida, caja = [], None
    for (gid, cluster, x_advance, _, y_offset), x in zip(glifos, xs):
        y0 = -y_offset * s
        fin = next(f for f in finales if f > cluster)
        salida.append({"texto": texto[cluster:fin], "x": _r(x), "avance": _r(x_advance * s),
                       "d": dibujar(fuente, gid, x, y0)})
        ext = fuente.hb_font.get_glyph_extents(gid)
        if ext and ext.width and ext.height:
            x1, y1 = x + ext.x_bearing * s, y0 - ext.y_bearing * s
            x2, y2 = x1 + ext.width * s, y1 - ext.height * s
            caja = [x1, y1, x2, y2] if caja is None else [min(caja[0], x1), min(caja[1], y1), max(caja[2], x2),
                                                         max(caja[3], y2)]
    extents = fuente.hb_font.get_font_extents("ltr")
    metricas = {"alto_mayuscula": _alto(fuente, "H", fuente.cap_os2), "altura_x": _alto(fuente, "x", fuente.x_os2),
                "ascendente": extents.ascender * s, "descendente": -extents.descender * s, "avance": avance,
                "caja": caja}
    metricas = {k: (None if v is None else [_r(c) for c in v] if isinstance(v, list) else _r(v))
                for k, v in metricas.items()}
    return {"glifos": salida, "metricas": metricas}


def nombre(par, clave, corte, texto, tratamiento, directorio=None, rol=None, minusculas_en_medio=()):
    """La respuesta 200 de /nombre para un pedido ya leido."""
    t0 = time.perf_counter()
    caja, espaciado = partes_tratamiento(tratamiento) if tratamiento is not None else (COMO_VIENE, 0.0)
    fuente = F.abrir(clave, corte, directorio, rol or "titular")
    transformado = aplicar_caja(texto, caja, minusculas_en_medio)
    if len(transformado) > MAX_TEXTO:   # ß -> SS, ﬄ -> FFL, İ -> i + punto: la caja puede alargar el texto
        raise ErrorPedido("texto_largo", f"el texto mide {len(transformado)} caracteres despues de aplicar la caja "
                                         f"(maximo {MAX_TEXTO})")
    resultado = contornos(fuente, transformado, espaciado)
    return {"par": par, **({"rol": rol} if rol else {}),
            "fuente": {"familia": corte["familia"], "archivo": corte["ruta"].rsplit("/", 1)[1], "ruta": corte["ruta"],
                       "licencia": corte["licencia"], "sha256": corte["sha256"], "italica": corte["italica"],
                       "italic_angle": fuente.italic_angle, "ejes": fuente.ejes},
            "texto": transformado, "tratamiento": tratamiento, "espaciado_em": espaciado, "unidades_em": UNIDADES_EM,
            "fill_rule": FILL_RULE, **resultado, "ms": round((time.perf_counter() - t0) * 1000, 1),
            "versiones": {p: importlib.metadata.version(p) for p in PAQUETES}}


def atender_nombre(cuerpo, manifiesto=None, directorio=None):
    """bytes del cuerpo -> (status, payload). 400 si el pedido esta mal; lo demas se lanza (500 en app.py)."""
    try:
        manifiesto = manifiesto or F.cargar_manifiesto()
        pedido = leer_nombre(leer_json(cuerpo, MAX_CUERPO_NOMBRE), manifiesto)
        return 200, nombre(*pedido[:5], directorio=directorio, rol=pedido[5],
                           minusculas_en_medio=leer_regla_titulo(manifiesto))
    except ErrorPedido as e:
        return 400, e.respuesta()
