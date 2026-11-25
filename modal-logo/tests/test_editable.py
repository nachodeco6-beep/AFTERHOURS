"""Tests de afterhours_logo/editable.py (W6, paso 5): el fixture compartido con TS (tests/svgEditable.test.ts de la web)
y la normalizacion de trazos reales de vtracer sobre recortes sinteticos. vtracer y resvg corren de verdad.
La paridad con los 137 simbolos de L0 esta en el repo del laboratorio (afterhours-ai/tests/test_w6_editable.py).

    python -B -m unittest discover -s modal-logo/tests
"""

import io
import json
import re
import sys
import unittest
from pathlib import Path

import numpy as np
import resvg_py
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from afterhours_logo import editable as E  # noqa: E402
from afterhours_logo import procesar  # noqa: E402

FIXTURE = json.loads((Path(__file__).resolve().parent / "fixtures" / "svg_editable.json").read_text(encoding="utf-8"))
IOU_512 = 0.999   # plan de W6, paso 5 (fijado antes de correr)


def aplicar(base, reemplazos):
    for buscar, reemplazar in reemplazos:
        if base.count(buscar) != 1:
            raise AssertionError(f"`{buscar}` aparece {base.count(buscar)} veces en la base")
        base = base.replace(buscar, reemplazar)
    return base


def opciones_chequeo(o):
    return {"fill": o.get("fill"), "tope_nodos": o.get("tope_nodos")}


def a_lado(svg, lado=512):
    """El SVG con el lado largo en `lado` px. Si no tiene viewBox (vtracer), se le agrega el de su width y height."""
    m = re.search(r' width="([0-9.]+)" height="([0-9.]+)"', svg)
    w, h = float(m.group(1)), float(m.group(2))
    escala = lado / max(w, h)
    nuevo = f' width="{round(w * escala)}" height="{round(h * escala)}"'
    if "viewBox=" not in svg:
        nuevo += f' viewBox="0 0 {m.group(1)} {m.group(2)}"'
    return svg[:m.start()] + nuevo + svg[m.end():]


def mascara(svg):
    """Render propio (resvg directo, alfa >= 128)."""
    with Image.open(io.BytesIO(bytes(resvg_py.svg_to_bytes(svg_string=svg)))) as imagen:
        return np.array(imagen.convert("RGBA"))[..., 3] >= 128


def iou(a, b):
    return (a & b).sum() / (a | b).sum()


def recorte_anillo(alto=160, ancho=220):
    """Tinta negra sobre blanco: un anillo (con agujero) y una isla dentro del agujero, mas una barra suelta."""
    ys, xs = np.mgrid[0:alto, 0:ancho]
    r = np.hypot(xs - 80, ys - 80)
    tinta = ((r < 60) & (r > 35)) | (r < 12) | ((xs > 160) & (xs < 200) & (ys > 30) & (ys < 130))
    return np.where(tinta, 0, 255).astype(np.uint8)


class Fixture(unittest.TestCase):
    def test_casos_del_fixture(self):
        self.assertGreaterEqual(len(FIXTURE["casos"]), 80)
        for caso in FIXTURE["casos"]:
            with self.subTest(caso["nombre"]):
                svg = aplicar(FIXTURE["base"], caso["reemplazos"])
                self.assertEqual(E.svg_editable(svg, **opciones_chequeo(caso["opciones"])), caso["violaciones"])

    def test_enteros(self):
        for caso in FIXTURE["enteros"]:
            with self.subTest(caso["nombre"]):
                self.assertEqual(E.svg_editable(caso["svg"], **opciones_chequeo(caso["opciones"])), caso["violaciones"])

    def test_cada_regla_del_plan_falla(self):
        """Los 5 del plan (transform, <image>, <text>, id repetido, fill distinto) y la textura (D28.11)."""
        por_nombre = {c["nombre"]: c for c in FIXTURE["casos"]}
        for nombre in ("transform en el path", "image", "text", "id repetido", "fill distinto del esperado",
                       "sin textura", "textura dirty"):
            caso = por_nombre[nombre]
            svg = aplicar(FIXTURE["base"], caso["reemplazos"])
            self.assertNotEqual(E.svg_editable(svg, **opciones_chequeo(caso["opciones"])), [], nombre)

    def test_numeros(self):
        for valor, esperado in FIXTURE["numeros"]:
            with self.subTest(valor):
                self.assertEqual(E.numero(valor), esperado)

    def test_normalizar_fixture(self):
        for caso in FIXTURE["normalizar"]:
            with self.subTest(caso["nombre"]):
                salida = E.normalizar(caso["entrada"], **caso["opciones"])
                self.assertEqual(salida, caso["salida"])
                self.assertEqual(E.svg_editable(salida), [])

    def test_errores_de_normalizar(self):
        for caso in FIXTURE["errores_normalizar"]:
            with self.subTest(caso["nombre"]):
                with self.assertRaises((ValueError, TypeError)):
                    E.normalizar(caso["entrada"], **caso["opciones"])

    def test_constantes(self):
        self.assertEqual(E.TEXTURAS, ("clean", "rough"))
        self.assertEqual(E.CASOS, ("cuadrado", "ancho", "alto"))
        self.assertEqual(E.GRUPOS, ("ah-simbolo", "ah-nombre", "ah-tagline", "ah-sello"))


class TrazoReal(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.recorte = recorte_anillo()
        cls.vtracer = procesar.vectorizar(cls.recorte)
        cls.editable = E.normalizar(cls.vtracer, caso="ancho", dhash="0f0f0f0f0f0f0f0f", textura="clean")

    def test_vtracer_trae_translate_y_subpaths(self):
        """Precondicion: si vtracer no pone translate ni agujeros, este test no prueba el normalizador."""
        self.assertRegex(self.vtracer, r'transform="translate\([1-9]')
        self.assertTrue(any(d.count("M") > 1 for d in procesar.paths_de(self.vtracer)))

    def test_editable_sin_violaciones(self):
        self.assertEqual(E.svg_editable(self.editable, fill="#000000", tope_nodos=1), ["nodos"])
        self.assertEqual(E.svg_editable(self.editable, fill="#000000"), [])
        self.assertNotIn("transform", self.editable)

    def test_mismos_nodos_y_paths(self):
        antes = procesar.paths_de(self.vtracer)
        despues = procesar.paths_de(self.editable)
        self.assertEqual(len(despues), len(antes))
        self.assertEqual([procesar.contar_nodos(d) for d in despues], [procesar.contar_nodos(d) for d in antes])

    def test_render_igual_al_de_vtracer(self):
        original, nuevo = mascara(a_lado(self.vtracer)), mascara(a_lado(self.editable))
        self.assertEqual(original.shape, nuevo.shape)
        self.assertGreaterEqual(iou(original, nuevo), IOU_512)
        self.assertEqual(mascara(self.editable).shape, self.recorte.shape)

    def test_sin_aplicar_el_translate_el_render_cambia(self):
        """Control del test de arriba: el mismo armado con los d sin mover no pasa la IoU."""
        ancho, alto, paths = E.leer_vtracer(self.vtracer)
        crudo = E.armar(E.numero(ancho), E.numero(alto), [E.mover_d(d, 0, 0) for d, *_ in paths], caso="ancho",
                        dhash="0f0f0f0f0f0f0f0f", textura="clean", color="#000000")
        self.assertLess(iou(mascara(a_lado(self.vtracer)), mascara(a_lado(crudo))), IOU_512)

    def test_color_y_titulo(self):
        svg = E.normalizar(self.vtracer, caso="ancho", dhash="0f0f0f0f0f0f0f0f", textura="rough", color="#1A2B3C",
                           titulo="Marca <Sur>")
        self.assertEqual(E.svg_editable(svg, fill="#1a2b3c"), [])
        self.assertEqual(E.svg_editable(svg, fill="#000000")[0], "fill_esperado:ah-simbolo-01")
        self.assertIn("<title>Marca &lt;Sur&gt;</title>", svg)
        self.assertIn('data-ah-textura="rough"', svg)

    def test_textura_obligatoria(self):
        with self.assertRaises(TypeError):
            E.normalizar(self.vtracer, caso="ancho", dhash="0f0f0f0f0f0f0f0f")


if __name__ == "__main__":
    unittest.main()
