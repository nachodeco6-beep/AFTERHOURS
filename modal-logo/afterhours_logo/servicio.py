"""W6, paso 7: lo que hace POST /procesar (funcion de CPU de modal-logo/app.py), sin modal ni fastapi para probarlo local.

    cuerpo {"imagen": base64 de la grilla (PNG o JPEG, 1024x1024), "detail", "texture"}
      -> procesar_grilla (pasos 3, 4 y 4b-2) -> por opcion entregable: normalizar (paso 5) -> svg_editable con el tope
         del logo -> version chica de 16 y 32 px (paso 6) -> svg_editable de cada chica

Tope de nodos de svg_editable segun el logo (Santino, 26/11; plan de W6, paso 7):
    simple + clean   LOGO_TOPE_MARGEN (330)
    simple + rough   LOGO_TOPE_ROUGH (1.000)
    detailed         sin tope (hasta que L1 lo defina, antes de W4)

Errores del pedido (ErrorPedido -> 400), ademas de los de pedidos.py:
    base64   la imagen no es base64 estricto (alfabeto, relleno) o esta vacia
    imagen   no se abre como PNG o JPEG
    tamano   no mide 1024x1024
    detail   detail fuera de procesar.DETAILS
    texture  texture fuera de editable.TEXTURAS
Una violacion de svg_editable en lo que se va a entregar es un error nuestro, no del pedido: se lanza (500), no se
esconde ni se descarta en silencio.
"""

import base64
import binascii
import importlib.metadata
import io
import time

from PIL import Image, UnidentifiedImageError

from . import chica as C
from . import editable as E
from . import procesar as P
from . import simplificar as S
from .pedidos import ErrorPedido, campos_exactos, leer_json

CAMPOS_PROCESAR = ("imagen", "detail", "texture")
FORMATOS = ("PNG", "JPEG")
COLOR = "#000000"   # la web recolorea reescribiendo los fill (plan de W6, seccion 10)
PAQUETES = ("numpy", "pillow", "resvg_py", "vtracer")


class SvgNoEditable(RuntimeError):
    """Lo que se iba a entregar no pasa svg_editable: un bug nuestro (500)."""


def tope_nodos(detail, texture):
    """El tope_nodos que /procesar le pasa a svg_editable: 330 en simple+clean, 1.000 en simple+rough, None en detailed."""
    if detail not in P.DETAILS:
        raise ValueError(f"detail desconocido: {detail!r}")
    if texture not in E.TEXTURAS:
        raise ValueError(f"texture desconocida: {texture!r}")
    if detail == "detailed":
        return None
    return S.LOGO_TOPE_ROUGH if texture == "rough" else S.LOGO_TOPE_MARGEN


def leer_procesar(obj):
    """{"imagen", "detail", "texture"} -> (bytes de la grilla, detail, texture)."""
    campos_exactos(obj, CAMPOS_PROCESAR)
    for campo in CAMPOS_PROCESAR:
        if not isinstance(obj[campo], str):
            raise ErrorPedido(f"tipo:{campo}", f"{campo} tiene que ser texto, llego {type(obj[campo]).__name__}")
    if obj["detail"] not in P.DETAILS:
        raise ErrorPedido("detail", f"detail desconocido {obj['detail']!r} (se esperaba uno de {list(P.DETAILS)})")
    if obj["texture"] not in E.TEXTURAS:
        raise ErrorPedido("texture", f"texture desconocida {obj['texture']!r} (se esperaba una de {list(E.TEXTURAS)})")
    if not obj["imagen"]:
        raise ErrorPedido("base64", "la imagen esta vacia")
    try:
        datos = base64.b64decode(obj["imagen"], validate=True)
    except binascii.Error as e:
        raise ErrorPedido("base64", f"la imagen no es base64 valido: {e}") from e
    try:
        with Image.open(io.BytesIO(datos)) as imagen:
            formato, tamano = imagen.format, imagen.size
            imagen.load()
    except (UnidentifiedImageError, OSError) as e:
        raise ErrorPedido("imagen", f"no se puede abrir la imagen: {e}") from e
    if formato not in FORMATOS:
        raise ErrorPedido("imagen", f"formato {formato} (se esperaba uno de {list(FORMATOS)})")
    if tamano != (P.GRILLA_PX, P.GRILLA_PX):
        raise ErrorPedido("tamano", f"la grilla mide {tamano[0]}x{tamano[1]}, se esperaba {P.GRILLA_PX}x{P.GRILLA_PX}")
    return datos, obj["detail"], obj["texture"]


def _chequear(svg, tope, que):
    violaciones = E.svg_editable(svg, fill=COLOR, tope_nodos=tope)
    if violaciones:
        raise SvgNoEditable(f"{que} no pasa svg_editable (tope {tope}): {violaciones}")


def _resumen_simplificacion(s):
    if s is None:
        return None
    return {k: s[k] for k in ("nivel", "nodos_antes", "nodos", "iou", "iou_nativa", "llega", "en_margen", "ms")} | {
        "intentos": len(s["intentos"])}


def opcion_publica(o, tope):
    """Lo que vuelve de una opcion. Entregable (descarte None): svg grande normalizado y chicas de 16 y 32 px, todos
    chequeados con svg_editable y el tope del logo."""
    salida = {"q": o["q"], "descarte": o["descarte"], "repetida_de": o["repetida_de"], "dhash": o["dhash"],
              "caso": o["vector"]["caso"] if o["vector"] else None, "textura": o["textura"],
              "nodos_vtracer": o["vector"]["nodos"] if o["vector"] else None,
              "simplificacion": _resumen_simplificacion(o["simplificacion"]), "nodos": None, "svg": None, "chica": None}
    if o["descarte"] is not None:
        return salida
    grande = E.normalizar(o["svg_entrega"], caso=o["vector"]["caso"], dhash=o["dhash"], textura=o["textura"], color=COLOR)
    _chequear(grande, tope, f"q{o['q']} grande")
    chicas = {}
    for lado in C.LADOS_CHICA:
        v = C.version_chica(grande, lado)
        _chequear(v["svg"], tope, f"q{o['q']} chica de {lado}")
        chicas[str(lado)] = {k: v[k] for k in ("svg", "w_formula", "w", "pasos", "trazo", "llega", "bbox")}
    salida.update(nodos=sum(E.nodos_d(d) for d in C.leer_grande(grande)["ds"]), svg=grande, chica=chicas)
    return salida


def procesar(datos, detail, texture):
    """La respuesta 200 de /procesar para una grilla ya leida."""
    tope = tope_nodos(detail, texture)
    t0 = time.perf_counter()
    grilla = P.procesar_grilla(datos, detail, texture)
    t1 = time.perf_counter()
    opciones = [opcion_publica(o, tope) for o in grilla["opciones"]]
    t2 = time.perf_counter()
    return {"mal_formada": grilla["mal_formada"], "detail": detail, "texture": texture, "tope_nodos": tope,
            "opciones": opciones, "entregables": sum(o["descarte"] is None for o in opciones),
            "ms": {"grilla": round((t1 - t0) * 1000, 1), "editable_y_chica": round((t2 - t1) * 1000, 1)},
            "versiones": {p: importlib.metadata.version(p) for p in PAQUETES}}


def atender_procesar(cuerpo):
    """bytes del cuerpo -> (status, payload). 400 si el pedido esta mal; lo demas se lanza (500 en app.py)."""
    try:
        datos, detail, texture = leer_procesar(leer_json(cuerpo))
    except ErrorPedido as e:
        return 400, e.respuesta()
    return 200, procesar(datos, detail, texture)
