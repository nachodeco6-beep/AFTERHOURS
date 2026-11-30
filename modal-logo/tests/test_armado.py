"""W6, paso 11: paridad del armado del logo de la web (src/lib/logoArmado.ts) con Python.

- Las 8 variantes armadas en TS de un simbolo real de L0 (fixtures/logo_armado.json, que tests/logoArmado.test.ts exige
  que sea la salida actual) pasan editable.svg_editable con el fill y el tope del logo: el mismo veredicto que da TS.
- El espaciado de shared/ai/logo_plantillas.json es el de nombre.ESPACIADO_EM (V5-N): la paridad que pedia el paso 10.
"""

import json
import sys
import unittest
from pathlib import Path

AQUI = Path(__file__).resolve().parent
sys.path.insert(0, str(AQUI.parent))

from afterhours_logo import editable as E  # noqa: E402
from afterhours_logo import nombre as N  # noqa: E402

WEB = AQUI.parents[1]
FIXTURE = AQUI / "fixtures" / "logo_armado.json"
PLANTILLAS = WEB / "shared" / "ai" / "logo_plantillas.json"
VARIANTES = ["horizontal", "horizontal-tagline", "vertical", "vertical-tagline", "sello", "isotipo", "isotipo-16",
             "isotipo-32"]


class Armado(unittest.TestCase):
    def setUp(self):
        self.fx = json.loads(FIXTURE.read_text(encoding="utf-8"))

    def test_las_8_variantes_pasan_svg_editable(self):
        self.assertEqual([v["variante"] for v in self.fx["variantes"]], VARIANTES)
        self.assertRegex(self.fx["fill"], r"^#[0-9a-f]{6}$")
        for v in self.fx["variantes"]:
            with self.subTest(variante=v["variante"]):
                self.assertEqual(E.svg_editable(v["svg"], fill=self.fx["fill"], tope_nodos=self.fx["tope_nodos"]), [])

    def test_variante_y_grupos(self):
        for v in self.fx["variantes"]:
            raiz = E.leer_xml(v["svg"])
            esperada = v["variante"].removesuffix("-16").removesuffix("-32")
            self.assertEqual(raiz["atributos"]["data-ah-variante"], esperada)
            grupos = [h["atributos"]["id"] for h in raiz["hijos"] if h["nombre"] == "g"]
            con_nombre = v["variante"] in ("horizontal", "horizontal-tagline", "vertical", "vertical-tagline")
            con_tagline = v["variante"].endswith("-tagline")
            esperados = ["ah-simbolo"] + (["ah-nombre"] if con_nombre else []) + (["ah-tagline"] if con_tagline else []) \
                + (["ah-sello"] if v["variante"] == "sello" else [])
            self.assertEqual(grupos, esperados, v["variante"])

    def test_el_chequeo_python_ve_un_svg_roto(self):
        # control: el mismo SVG con un fill distinto del del logo no pasa (el chequeo no es de adorno)
        v = self.fx["variantes"][0]
        roto = v["svg"].replace(f'fill="{self.fx["fill"]}"', 'fill="#123456"', 1)
        self.assertIn("fill_esperado:ah-simbolo-01", E.svg_editable(roto, fill=self.fx["fill"]))


class Espaciado(unittest.TestCase):
    def test_paridad_con_logo_plantillas(self):
        plantillas = json.loads(PLANTILLAS.read_text(encoding="utf-8"))
        self.assertEqual(plantillas["espaciado_em"], N.ESPACIADO_EM)
        self.assertEqual(set(plantillas["espaciado_em"]), {t.split("-")[1] for t in E.TRATAMIENTOS})


if __name__ == "__main__":
    unittest.main()
