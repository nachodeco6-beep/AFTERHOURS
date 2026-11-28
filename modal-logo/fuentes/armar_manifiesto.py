"""W6, paso 10: arma modal-logo/fuentes/manifiesto.json (CON RED; se corre a mano cuando cambian los pares).

    python modal-logo/fuentes/armar_manifiesto.py

1. Lee los 62 pares de src/data/typePairs.ts con node (Node 24 ejecuta .ts) y saca el corte de cada titular: familia,
   peso (`weight ?? 400`), itálica (`fontStyle: 'italic'`) y los ejes de `fontVariationSettings`.
2. Por familia, METADATA.pb de github.com/google/fonts en el commit fijo (en ofl/, apache/ o ufl/).
3. Elige el archivo: variable con ese estilo (el peso tiene que entrar en su eje wght) o estatico con ese estilo y peso.
4. Baja cada archivo y su licencia y anota sha256 y bytes.
Para (exit 1) si no da 62 pares y 61 cortes, si una familia no esta o si no hay archivo para un corte.

El opsz no va en el manifiesto: lo pone afterhours_logo/fuentes.py al abrir la fuente (72 recortado al rango).
"""

import hashlib
import json
import re
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path

AQUI = Path(__file__).resolve().parent
WEB = AQUI.parents[1]
TYPE_PAIRS = WEB / "src" / "data" / "typePairs.ts"
SALIDA = AQUI / "manifiesto.json"

FUENTE = "github.com/google/fonts"
BASE_URL = "https://raw.githubusercontent.com/google/fonts"
COMMIT = "5026800714d07231937d92eb4cceabf06e05d74e"   # main del 26/11/2026
DIRECTORIOS = {"ofl": ("OFL-1.1", "OFL.txt"), "apache": ("Apache-2.0", "LICENSE.txt"), "ufl": ("UFL-1.0", "UFL.txt")}
PARES = 62
CORTES = 61
TIMEOUT_S = 60
VARIACION = re.compile(r"""\s*'([A-Za-z0-9 ]{4})'\s+(-?[0-9]+(?:\.[0-9]+)?)\s*""")


def pares_de_typepairs(path=TYPE_PAIRS):
    """[{id, display}] de TYPE_PAIRS, leido con node."""
    codigo = (f"import {{ TYPE_PAIRS }} from {json.dumps(path.resolve().as_uri())};"
              "process.stdout.write(JSON.stringify(TYPE_PAIRS.map(p => ({ id: p.id, display: p.display }))))")
    salida = subprocess.run(["node", "--input-type=module", "-e", codigo], capture_output=True, text=True,
                            encoding="utf-8", check=True)
    return json.loads(salida.stdout)


def ejes_de_estilo(style):
    """Los ejes de fontVariationSettings ("'SOFT' 100, 'WONK' 1" -> {"SOFT": 100}). fontStretch no se usa en titulares:
    si aparece, error (no hay regla para traducirlo)."""
    style = style or {}
    if "fontStretch" in style:
        raise ValueError(f"fontStretch en una titular no tiene regla: {style}")
    texto = style.get("fontVariationSettings")
    if not texto:
        return {}
    ejes = {}
    for parte in texto.split(","):
        m = VARIACION.fullmatch(parte)
        if not m:
            raise ValueError(f"fontVariationSettings no se entiende: {texto!r}")
        ejes[m.group(1)] = float(m.group(2))
    return ejes


def corte_de(display):
    familia = display["family"]
    italica = (display.get("style") or {}).get("fontStyle") == "italic"
    peso = display.get("weight", 400)
    ejes = ejes_de_estilo(display.get("style"))
    clave = f"{familia}|{'italic' if italica else 'normal'}|{peso}" + "".join(
        f"|{k}={v:g}" for k, v in sorted(ejes.items()))
    return clave, {"familia": familia, "italica": italica, "peso": peso, "ejes": ejes}


def bajar(ruta):
    with urllib.request.urlopen(f"{BASE_URL}/{COMMIT}/{ruta}", timeout=TIMEOUT_S) as r:
        return r.read()


def metadata(familia):
    """(directorio, texto de METADATA.pb) de la familia."""
    carpeta = familia.lower().replace(" ", "")
    for d in DIRECTORIOS:
        try:
            return d, carpeta, bajar(f"{d}/{carpeta}/METADATA.pb").decode("utf-8")
        except urllib.error.HTTPError as e:
            if e.code != 404:
                raise
    raise LookupError(f"{familia}: no esta en {list(DIRECTORIOS)} de google/fonts@{COMMIT}")


def leer_metadata(texto):
    """{"fonts": [{style, weight, filename}], "axes": {tag: (min, max)}}."""
    fonts = [{"style": re.search(r'style: "([^"]+)"', b).group(1), "weight": int(re.search(r"weight: (\d+)", b).group(1)),
              "filename": re.search(r'filename: "([^"]+)"', b).group(1)}
             for b in re.findall(r"^fonts \{\n(.*?)^\}", texto, re.S | re.M)]
    axes = {m.group(1): (float(m.group(2)), float(m.group(3))) for m in re.finditer(
        r'^axes \{\n\s*tag: "([^"]+)"\n\s*min_value: ([-0-9.]+)\n\s*max_value: ([-0-9.]+)\n\}', texto, re.M)}
    return {"fonts": fonts, "axes": axes}


def elegir_archivo(corte, meta):
    estilo = "italic" if corte["italica"] else "normal"
    candidatos = [f for f in meta["fonts"] if f["style"] == estilo]
    variables = sorted({f["filename"] for f in candidatos if "[" in f["filename"]})
    if variables:
        if len(variables) != 1:
            raise LookupError(f"{corte['familia']} {estilo}: mas de un variable {variables}")
        rango = meta["axes"].get("wght")
        if rango and not rango[0] <= corte["peso"] <= rango[1]:
            raise LookupError(f"{corte['familia']}: peso {corte['peso']} fuera de wght {rango}")
        if not rango and corte["peso"] != 400:
            raise LookupError(f"{corte['familia']}: variable sin wght y peso {corte['peso']}")
        for eje in corte["ejes"]:
            if eje not in meta["axes"]:
                raise LookupError(f"{corte['familia']}: el eje {eje} no esta en {sorted(meta['axes'])}")
        return variables[0], True
    if corte["ejes"]:
        raise LookupError(f"{corte['familia']}: ejes {corte['ejes']} en una fuente estatica")
    exactos = [f["filename"] for f in candidatos if f["weight"] == corte["peso"]]
    if len(exactos) != 1:
        raise LookupError(f"{corte['familia']} {estilo} {corte['peso']}: {len(exactos)} archivos estaticos")
    return exactos[0], False


def sha256(datos):
    return hashlib.sha256(datos).hexdigest()


def armar():
    pares = pares_de_typepairs()
    if len(pares) != PARES or len({p["id"] for p in pares}) != PARES:
        raise SystemExit(f"typePairs.ts tiene {len(pares)} pares (ids distintos: {len({p['id'] for p in pares})}); "
                         f"se esperaban {PARES}")
    cortes, por_par = {}, {}
    for p in pares:
        clave, corte = corte_de(p["display"])
        por_par[str(p["id"])] = clave
        cortes.setdefault(clave, corte)
    if len(cortes) != CORTES:
        raise SystemExit(f"{len(cortes)} cortes de titular; se esperaban {CORTES}")
    for clave, corte in sorted(cortes.items()):
        d, carpeta, texto = metadata(corte["familia"])
        meta = leer_metadata(texto)
        archivo, variable = elegir_archivo(corte, meta)
        licencia, licencia_archivo = DIRECTORIOS[d]
        datos = bajar(f"{d}/{carpeta}/{archivo}")
        lic = bajar(f"{d}/{carpeta}/{licencia_archivo}")
        if datos[:4] not in (b"\x00\x01\x00\x00", b"true"):
            raise SystemExit(f"{archivo} no es un TTF (empieza con {datos[:4]!r})")
        corte.update(variable=variable, ruta=f"{d}/{carpeta}/{archivo}", licencia=licencia, sha256=sha256(datos),
                     bytes=len(datos), licencia_ruta=f"{d}/{carpeta}/{licencia_archivo}", licencia_sha256=sha256(lic),
                     licencia_bytes=len(lic))
        print(f"{clave:40} {corte['ruta']:60} {licencia:10} {len(datos):>8}", flush=True)
    manifiesto = {"fuente": FUENTE, "base_url": BASE_URL, "commit": COMMIT,
                  "regla_opsz": "72 recortado al rango del archivo (afterhours_logo/fuentes.py)",
                  "cortes": dict(sorted(cortes.items())), "pares": dict(sorted(por_par.items(), key=lambda kv: int(kv[0])))}
    SALIDA.write_text(json.dumps(manifiesto, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    licencias = {}
    for c in cortes.values():
        licencias[c["licencia"]] = licencias.get(c["licencia"], 0) + 1
    print(json.dumps({"pares": len(por_par), "cortes": len(cortes), "licencias": licencias,
                      "bytes": sum(c["bytes"] for c in cortes.values())}))


if __name__ == "__main__":
    sys.exit(armar())
