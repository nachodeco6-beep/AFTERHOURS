"""W6, paso 10: baja las tipografias del manifiesto (google/fonts, commit fijo) y verifica cada sha256.

    python bajar.py <manifiesto.json> <carpeta destino>

Lo corre la imagen de Modal de /nombre al construirse (modal-logo/app.py) y, local, el test con red
(modal-logo/tests_red/). Solo biblioteca estandar: corre antes de instalar el paquete.

Cada archivo (fuentes y licencias) queda en <destino>/<ruta en google/fonts>. Si ya esta y su sha256 coincide, no se
vuelve a bajar. Un sha256 distinto (bajado o ya presente) es un error: exit 1, sin dejar el archivo malo.
"""

import hashlib
import json
import os
import sys
import tempfile
import urllib.error
import urllib.request
from pathlib import Path, PureWindowsPath

TIMEOUT_S = 60
INTENTOS = 3


class ShaDistinto(RuntimeError):
    pass


def sha256(datos):
    return hashlib.sha256(datos).hexdigest()


def ruta_dentro_del_destino(ruta):
    """ValueError si la ruta del manifiesto saldria de la carpeta de destino: absoluta (con raiz o letra de unidad) o con
    un `..`. PureWindowsPath parte por la barra y por la contrabarra, asi que los dos estilos quedan cubiertos."""
    p = PureWindowsPath(ruta)
    if not ruta or p.anchor or ".." in p.parts:
        raise ValueError(f"ruta del manifiesto fuera de la carpeta de destino: {ruta!r}")


def archivos(manifiesto):
    """[(ruta, sha256, bytes)] de las fuentes y las licencias del manifiesto, sin repetir, en orden de ruta."""
    vistos = {}
    for corte in [*manifiesto["cortes"].values(), *manifiesto.get("cortes_texto", {}).values()]:
        for ruta, sha, n in ((corte["ruta"], corte["sha256"], corte["bytes"]),
                             (corte["licencia_ruta"], corte["licencia_sha256"], corte["licencia_bytes"])):
            ruta_dentro_del_destino(ruta)
            if ruta in vistos and vistos[ruta] != (sha, n):
                raise ValueError(f"{ruta} figura con dos sha256 distintos en el manifiesto")
            vistos[ruta] = (sha, n)
    return [(r, s, n) for r, (s, n) in sorted(vistos.items())]


def url(manifiesto, ruta):
    return f"{manifiesto['base_url']}/{manifiesto['commit']}/{ruta}"


def _leer(abrir, u):
    """El cuerpo de u. Un error de red se reintenta hasta INTENTOS veces en total y el ultimo se relanza; un sha256
    distinto no se reintenta (lo controla bajar)."""
    for intento in range(1, INTENTOS + 1):
        try:
            with abrir(u, timeout=TIMEOUT_S) as r:
                return r.read()
        except (urllib.error.URLError, TimeoutError, ConnectionError):
            if intento == INTENTOS:
                raise


def bajar(manifiesto_path, destino, abrir=urllib.request.urlopen):
    """Baja lo que falta y verifica todo. Devuelve {"bajados": n, "presentes": n}."""
    manifiesto = json.loads(Path(manifiesto_path).read_text(encoding="utf-8"))
    destino = Path(destino)
    cuenta = {"bajados": 0, "presentes": 0}
    for ruta, sha, n in archivos(manifiesto):
        final = destino / ruta
        if final.exists():
            actual = sha256(final.read_bytes())
            if actual != sha:
                raise ShaDistinto(f"{ruta}: el archivo presente tiene sha256 {actual}, el manifiesto dice {sha}")
            cuenta["presentes"] += 1
            continue
        datos = _leer(abrir, url(manifiesto, ruta))
        if sha256(datos) != sha or len(datos) != n:
            raise ShaDistinto(f"{ruta}: bajado con sha256 {sha256(datos)} y {len(datos)} bytes; "
                              f"el manifiesto dice {sha} y {n}")
        final.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=final.parent, prefix=".bajando-")
        with os.fdopen(fd, "wb") as f:
            f.write(datos)
        os.replace(tmp, final)
        cuenta["bajados"] += 1
    return cuenta


def main(argv):
    if len(argv) != 3:
        print(__doc__.strip().splitlines()[2].strip(), file=sys.stderr)
        return 2
    cuenta = bajar(argv[1], argv[2])
    print(json.dumps(cuenta))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
