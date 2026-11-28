"""W6, paso 10: test de integracion CON RED (no corre en la suite normal: esta fuera de modal-logo/tests).

    python -B -m unittest discover -s modal-logo/tests_red
    (opcional) AH_SALIDA=<archivo.json> para guardar el detalle por par

1. fuentes/bajar.py baja los 61 cortes del manifiesto (google/fonts, commit fijo) a AH_FUENTES o modal-logo/.fuentes,
   verificando cada sha256 (si ya estan, solo verifica).
2. Los 62 pares dan contornos no vacios en los 7 tratamientos ("Patio Musgo"): todo glifo que no es espacio tiene `d`,
   y el grupo ah-nombre pasa svg_editable.
3. Dato, no falla: que cortes no tienen algun caracter de "Ñandú Café" (glifo_faltante).
"""

import importlib.util
import json
import os
import sys
import time
import unittest
from pathlib import Path

MODAL_LOGO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(MODAL_LOGO))
sys.path.insert(0, str(MODAL_LOGO / "tests"))

from afterhours_logo import editable as E  # noqa: E402
from afterhours_logo import fuentes as F  # noqa: E402
from afterhours_logo import nombre as N  # noqa: E402
from test_nombre import svg_ah_nombre  # noqa: E402

TEXTO = "Patio Musgo"
TEXTO_ES = "Ñandú Café"


def cargar_bajar():
    spec = importlib.util.spec_from_file_location("_bajar", MODAL_LOGO / "fuentes" / "bajar.py")
    modulo = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(modulo)
    return modulo


class Las62Titulares(unittest.TestCase):
    def test_download_and_outlines_for_the_62_pairs(self):
        destino = F.dir_fuentes()
        t0 = time.perf_counter()
        cuenta = cargar_bajar().bajar(F.MANIFIESTO, destino)
        print(f"bajar: {cuenta} en {time.perf_counter() - t0:.1f} s -> {destino}", flush=True)
        manifiesto = F.cargar_manifiesto()
        self.assertEqual(len(manifiesto["pares"]), 62)
        detalle, sin_es = [], {}
        for par in sorted(manifiesto["pares"], key=int):
            fila = {"par": int(par), "corte": manifiesto["pares"][par], "tratamientos": {}}
            for tratamiento in E.TRATAMIENTOS:
                with self.subTest(par=par, tratamiento=tratamiento):
                    cuerpo = json.dumps({"par": int(par), "texto": TEXTO, "tratamiento": tratamiento}).encode()
                    status, p = N.atender_nombre(cuerpo, manifiesto, destino)
                    self.assertEqual(status, 200, p)
                    tinta = [g for g in p["glifos"] if g["texto"] != " "]
                    self.assertTrue(tinta)
                    self.assertTrue(all(g["d"] for g in tinta), [g["texto"] for g in tinta if not g["d"]])
                    self.assertEqual(E.svg_editable(svg_ah_nombre(p), fill="#1a2b3c"), [])
                    fila["tratamientos"][tratamiento] = {"texto": p["texto"], "glifos": len(p["glifos"]),
                                                         "avance": p["metricas"]["avance"], "ejes": p["fuente"]["ejes"]}
            status, p = N.atender_nombre(json.dumps({"par": int(par), "texto": TEXTO_ES,
                                                     "tratamiento": "titulo-normal"}).encode(), manifiesto, destino)
            fila["ñandú_café"] = "ok" if status == 200 else p["detalle"]
            if status != 200:
                sin_es[fila["corte"]] = p["detalle"]
            detalle.append(fila)
        print(f"62 pares x 7 tratamientos con {TEXTO!r}: ok", flush=True)
        print(f"cortes sin algun caracter de {TEXTO_ES!r}: {len(sin_es)}", flush=True)
        for corte, detalle_error in sorted(sin_es.items()):
            print(f"  {corte}: {detalle_error}", flush=True)
        salida = os.environ.get("AH_SALIDA")
        if salida:
            Path(salida).parent.mkdir(parents=True, exist_ok=True)
            Path(salida).write_text(json.dumps({"commit": manifiesto["commit"], "texto": TEXTO, "texto_es": TEXTO_ES,
                                                "bajar": cuenta, "sin_texto_es": sin_es, "pares": detalle},
                                               ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
            print(f"detalle -> {salida}", flush=True)


if __name__ == "__main__":
    unittest.main()
