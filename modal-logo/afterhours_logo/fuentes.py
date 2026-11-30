"""W6, paso 10: de un par del catalogo a la fuente lista para dar forma al nombre (HarfBuzz con los ejes puestos).

Fuente de las tipografias: github.com/google/fonts en un commit fijo; modal-logo/fuentes/manifiesto.json guarda por
corte la ruta, el sha256, la licencia, la italica, el peso y los ejes de fontVariationSettings, y por par (62 ids) su
corte. En Modal los archivos se bajan al construir la imagen (fuentes/bajar.py) a la carpeta de AH_FUENTES; local, a
modal-logo/.fuentes/ (solo para el test con red). Plan de W6, seccion 11.

Regla de ejes (Santino, 28/11):
    wght   el peso del par (`weight ?? 400` en typePairs.ts)
    otros  los de fontVariationSettings del par (Fraunces: SOFT 100)
    opsz   si el archivo lo tiene y el par no lo nombra: OPSZ (72) recortado al rango del archivo (PROVISIONAL)
    resto  el default del archivo
Un eje que el archivo no tiene, un valor fuera de rango, un archivo que falta o con otro sha256 son errores nuestros
(FuenteNoDisponible -> 500), no del pedido.
"""

import functools
import hashlib
import io
import json
import os
from dataclasses import dataclass
from pathlib import Path

import uharfbuzz as hb
from fontTools.ttLib import TTFont

AQUI = Path(__file__).resolve().parent
MANIFIESTO = AQUI.parent / "fuentes" / "manifiesto.json"   # en Modal: /root/fuentes/manifiesto.json
DIR_LOCAL = AQUI.parent / ".fuentes"
OPSZ = 72.0   # Santino, 28/11: como el navegador con el titular a 72 px (PROVISIONAL hasta Nacho)


class FuenteNoDisponible(RuntimeError):
    """La fuente de un par no se puede usar: falta el archivo, otro sha256 o ejes que no entran. Error nuestro (500)."""


@dataclass(frozen=True)
class Fuente:
    clave: str
    corte: dict
    upem: int
    ejes: dict
    italic_angle: float
    cap_os2: int
    x_os2: int
    hb_font: object


def dir_fuentes():
    return Path(os.environ.get("AH_FUENTES") or DIR_LOCAL)


@functools.lru_cache(maxsize=4)
def _leer_manifiesto(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def cargar_manifiesto(path=None):
    return _leer_manifiesto(str(path or MANIFIESTO))


ROLES = ("titular", "texto")


def corte_de_par(manifiesto, par, rol="titular"):
    """(clave, corte) de la titular (o, con rol "texto", de la tipografia de texto) del par, o None si el par no esta."""
    if rol not in ROLES:
        raise ValueError(f"rol desconocido: {rol!r}")
    pares, cortes = ("pares", "cortes") if rol == "titular" else ("textos", "cortes_texto")
    clave = manifiesto[pares].get(str(par))
    if clave is None:
        return None
    return clave, manifiesto[cortes][clave]


def ejes_finales(corte, fvar, rol="titular"):
    """Los ejes que se ponen, segun la regla del modulo. fvar = {tag: (min, default, max)} del archivo. El opsz de 72
    es de la titular: en el texto no se fuerza (plan_W6.md, seccion 13)."""
    if not corte["variable"]:
        if fvar or corte["ejes"]:
            raise FuenteNoDisponible(f"{corte['familia']}: corte estatico con ejes (fvar {sorted(fvar)}, "
                                     f"pedidos {corte['ejes']})")
        return {}
    ejes = {}
    if "wght" in fvar:
        ejes["wght"] = float(corte["peso"])
    elif corte["peso"] != 400:
        raise FuenteNoDisponible(f"{corte['familia']}: peso {corte['peso']} y el archivo no tiene wght")
    for tag, valor in corte["ejes"].items():
        ejes[tag] = float(valor)
    if rol == "titular" and "opsz" in fvar and "opsz" not in ejes:
        minimo, _, maximo = fvar["opsz"]
        ejes["opsz"] = min(max(OPSZ, minimo), maximo)
    for tag, valor in ejes.items():
        if tag not in fvar:
            raise FuenteNoDisponible(f"{corte['familia']}: el archivo no tiene el eje {tag}")
        minimo, _, maximo = fvar[tag]
        if not minimo <= valor <= maximo:
            raise FuenteNoDisponible(f"{corte['familia']}: {tag}={valor} fuera de [{minimo}, {maximo}]")
    return ejes


def abrir(clave, corte, directorio=None, rol="titular"):
    """La Fuente del corte, leida de <directorio>/<ruta> y verificada por sha256."""
    path = Path(directorio or dir_fuentes()) / corte["ruta"]
    return _abrir(clave, str(path), json.dumps(corte, sort_keys=True), rol)


@functools.lru_cache(maxsize=8)
def _abrir(clave, path, corte_json, rol):
    corte = json.loads(corte_json)
    try:
        datos = Path(path).read_bytes()
    except FileNotFoundError as e:
        raise FuenteNoDisponible(f"{clave}: no esta el archivo {path}") from e
    sha = hashlib.sha256(datos).hexdigest()
    if sha != corte["sha256"]:
        raise FuenteNoDisponible(f"{clave}: {path} tiene sha256 {sha}, el manifiesto dice {corte['sha256']}")
    tt = TTFont(io.BytesIO(datos), lazy=True)
    fvar = {a.axisTag: (a.minValue, a.defaultValue, a.maxValue) for a in tt["fvar"].axes} if "fvar" in tt else {}
    ejes = ejes_finales(corte, fvar, rol)
    face = hb.Face(hb.Blob(datos))
    font = hb.Font(face)
    font.scale = (face.upem, face.upem)
    if ejes:
        font.set_variations(ejes)
    os2 = tt["OS/2"]
    return Fuente(clave=clave, corte=corte, upem=face.upem, ejes=ejes, italic_angle=float(tt["post"].italicAngle),
                  cap_os2=int(getattr(os2, "sCapHeight", 0) or 0), x_os2=int(getattr(os2, "sxHeight", 0) or 0),
                  hb_font=font)
