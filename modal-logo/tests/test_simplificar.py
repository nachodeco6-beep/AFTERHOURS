"""Tests de afterhours_logo/simplificar.py (paso 4 de W6) con figuras sinteticas. vtracer y resvg corren de verdad. La
prueba con los 29 simbolos de L0 que pasan de 300 nodos esta en el repo del laboratorio
(afterhours-ai/tests/test_w6_simplificar.py).

    python -B -m unittest discover -s modal-logo/tests
"""

import io
import sys
import unittest
from pathlib import Path
from unittest import mock

import numpy as np
import resvg_py
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from afterhours_logo import procesar, simplificar  # noqa: E402

C = procesar.CUAD_PX


def anillo(lado=300, dientes=60, amp=3):
    """Anillo con el borde dentado (tinta negra sobre blanco, array L). Con 60 dientes y amplitud 3, vtracer da 303
    nodos: pasa del tope real."""
    yy, xx = np.mgrid[:lado, :lado]
    c = lado / 2
    th = np.arctan2(yy - c, xx - c)
    r = np.hypot(yy - c, xx - c)
    rad = 110 + amp * np.sin(dientes * th) + 3 * np.sin(7 * th + 1)
    return np.where((r < rad) & ~(r < rad * 0.45), 0, 255).astype(np.uint8)


def mascara_propia(svg):
    """Render independiente de simplificar.py (resvg directo, alfa >= 128)."""
    with Image.open(io.BytesIO(bytes(resvg_py.svg_to_bytes(svg_string=svg)))) as imagen:
        return np.array(imagen.convert("RGBA"))[..., 3] >= 128


def iou_propia(a, b):
    return int((a & b).sum()) / int((a | b).sum())


def nodos_propios(svg):
    return sum(procesar.contar_nodos(d) for d in procesar.paths_de(svg))


def png(rgb):
    buffer = io.BytesIO()
    Image.fromarray(rgb, "RGB").save(buffer, format="PNG")
    return buffer.getvalue()


def grilla_con_anillos(*qs):
    """Grilla de 1024 con el anillo dentado (300x300) en los cuadrantes `qs`, a 106 px del borde de cada uno."""
    rgb = np.full((procesar.GRILLA_PX, procesar.GRILLA_PX, 3), 255, dtype=np.uint8)
    figura = anillo()
    for q in qs:
        ox, oy = ((q - 1) % 2) * C + 106, ((q - 1) // 2) * C + 106
        rgb[oy:oy + 300, ox:ox + 300] = figura[..., None]
    return rgb


class Constantes(unittest.TestCase):
    def test_tope_iou_and_the_ladder_fixed_before_running_against_l0(self):
        self.assertEqual(simplificar.LOGO_TOPE_NODOS, 300)
        self.assertEqual(simplificar.IOU_MIN, 0.90)
        self.assertEqual(simplificar.NIVELES, (
            (1.0, 4, 60, 6.0, 45),
            (1.0, 4, 90, 8.0, 60),
            (1.0, 4, 120, 10.0, 90),
            (0.75, 4, 120, 10.0, 90),
            (0.5, 4, 120, 10.0, 90),
            (0.5, 8, 120, 10.0, 90),
        ))

    def test_a_level_only_changes_its_four_vtracer_arguments(self):
        args = simplificar.args_de((0.5, 8, 120, 10.0, 90))
        self.assertEqual(args, ("binary", "stacked", "spline", 8, 6, 16, 120, 10.0, 10, 90, 8))
        self.assertEqual(procesar.VTRACER_ARGS, ("binary", "stacked", "spline", 4, 6, 16, 60, 4.0, 10, 45, 8))


class Simplificar(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.recorte = anillo()
        cls.svg = procesar.vectorizar(cls.recorte)
        cls.nodos = nodos_propios(cls.svg)
        cls.original = mascara_propia(cls.svg)

    def test_the_fixture_is_over_the_real_tope(self):
        self.assertEqual(self.nodos, 303)

    def test_at_the_tope_nothing_is_retraced(self):
        r = simplificar.simplificar(self.recorte, self.svg, tope=self.nodos)
        self.assertEqual((r["nivel"], r["nodos_antes"], r["nodos"], r["llega"], r["intentos"]),
                         (0, self.nodos, self.nodos, True, []))
        self.assertIs(r["svg"], self.svg)

    def test_with_the_real_tope_it_goes_down_to_300_or_less(self):
        r = simplificar.simplificar(self.recorte, self.svg)
        self.assertTrue(r["llega"])
        self.assertEqual(r["nivel"], 1)
        self.assertEqual(r["nodos_antes"], 303)
        self.assertLessEqual(nodos_propios(r["svg"]), 300)
        self.assertGreaterEqual(iou_propia(self.original, mascara_propia(r["svg"])), 0.90)

    def test_the_first_level_that_meets_both_conditions_is_kept(self):
        tope = self.nodos // 2
        r = simplificar.simplificar(self.recorte, self.svg, tope=tope)
        self.assertTrue(r["llega"])
        self.assertGreater(r["nivel"], 1)
        nodos = nodos_propios(r["svg"])
        iou = iou_propia(self.original, mascara_propia(r["svg"]))
        self.assertLessEqual(nodos, tope)
        self.assertGreaterEqual(iou, 0.90)
        self.assertEqual((r["nodos"], r["iou"]), (nodos, round(iou, 4)))
        self.assertEqual([i["nivel"] for i in r["intentos"]], list(range(1, r["nivel"] + 1)))
        for intento in r["intentos"][:-1]:
            # cada nivel anterior: se retraza de nuevo y falla alguna de las dos condiciones
            svg = simplificar.vectorizar_nivel(self.recorte, simplificar.NIVELES[intento["nivel"] - 1])
            n, i = nodos_propios(svg), iou_propia(self.original, mascara_propia(svg))
            self.assertEqual((intento["nodos"], intento["iou"]), (n, round(i, 4)))
            self.assertTrue(n > tope or i < 0.90, intento)
        self.assertEqual(r["intentos"][-1]["nodos"], nodos)

    def test_a_level_exactly_at_the_tope_is_accepted(self):
        primero = simplificar.simplificar(self.recorte, self.svg, tope=1)["intentos"][0]
        r = simplificar.simplificar(self.recorte, self.svg, tope=primero["nodos"])
        self.assertEqual((r["nivel"], r["nodos"], r["llega"]), (1, primero["nodos"], True))

    def test_the_iou_threshold_can_block_a_level_under_the_tope(self):
        tope = self.nodos // 2
        r = simplificar.simplificar(self.recorte, self.svg, tope=tope, iou_min=0.999)
        self.assertFalse(r["llega"])
        self.assertTrue(any(i["nodos"] <= tope for i in r["intentos"]))

    def test_when_no_level_reaches_there_is_no_svg_and_all_six_were_tried(self):
        r = simplificar.simplificar(self.recorte, self.svg, tope=1)
        self.assertEqual((r["nivel"], r["nodos"], r["iou"], r["llega"], r["svg"]), (None, None, None, False, None))
        self.assertEqual([i["nivel"] for i in r["intentos"]], [1, 2, 3, 4, 5, 6])
        self.assertEqual([i["escala"] for i in r["intentos"]], [1.0, 1.0, 1.0, 0.75, 0.5, 0.5])

    def test_a_half_scale_level_comes_back_to_the_crop_size(self):
        svg = simplificar.vectorizar_nivel(self.recorte, simplificar.NIVELES[4])
        mask = mascara_propia(svg)
        self.assertEqual(mask.shape, self.recorte.shape)
        self.assertIn('width="300" height="300"', svg)
        self.assertGreaterEqual(iou_propia(self.original, mask), 0.95)
        self.assertLess(nodos_propios(svg), nodos_propios(simplificar.vectorizar_nivel(self.recorte,
                                                                                         simplificar.NIVELES[2])))


class Escalar(unittest.TestCase):
    def test_x_and_y_are_scaled_separately_by_command(self):
        self.assertEqual(simplificar.escalar_d("M1 2 C1 2 3 4 5 6 L-1 0.5 H7 V8 Z", 2, 3),
                         "M 2 6 C 2 6 6 12 10 18 L -2 1.5 H 14 V 24 Z")

    def test_arcs_are_an_error(self):
        with self.assertRaisesRegex(ValueError, "no se puede escalar"):
            simplificar.escalar_d("M0 0 A1 1 0 0 1 2 2", 2, 2)

    def test_header_and_translate_are_scaled(self):
        svg = ('<svg version="1.1" xmlns="http://www.w3.org/2000/svg" width="100" height="50">'
               '<path d="M0 0 L10 10 Z" fill="#000000" transform="translate(4,6)"/></svg>')
        salida = simplificar.escalar_svg(svg, 200, 150)
        self.assertIn('width="200" height="150"', salida)
        self.assertIn('d="M 0 0 L 20 30 Z"', salida)
        self.assertIn('transform="translate(8,18)"', salida)
        self.assertEqual(simplificar.nodos_de(salida), 2)


class EnLaGrilla(unittest.TestCase):
    def test_simple_delivers_the_simplified_svg_and_keeps_the_l0_trace(self):
        o = procesar.procesar_grilla(png(grilla_con_anillos(1)), "simple", "clean")["opciones"][0]
        self.assertIsNone(o["descarte"])
        self.assertEqual(o["vector"]["nodos"], o["simplificacion"]["nodos_antes"])
        self.assertGreater(o["vector"]["nodos"], 300)
        self.assertEqual(nodos_propios(o["svg"]), o["vector"]["nodos"])
        self.assertLessEqual(nodos_propios(o["svg_entrega"]), 300)
        self.assertIs(o["svg_entrega"], o["simplificacion"]["svg"])

    def test_detailed_is_not_simplified(self):
        o = procesar.procesar_grilla(png(grilla_con_anillos(1)), "detailed", "clean")["opciones"][0]
        self.assertIsNone(o["simplificacion"])
        self.assertIs(o["svg_entrega"], o["svg"])
        self.assertGreater(nodos_propios(o["svg_entrega"]), 300)
        self.assertIsNone(o["descarte"])

    def test_one_that_does_not_reach_is_discarded_and_is_not_a_reference(self):
        with mock.patch.object(simplificar, "LOGO_TOPE_NODOS", 1):
            ops = procesar.procesar_grilla(png(grilla_con_anillos(1, 2)), "simple", "clean")["opciones"]
        self.assertEqual(ops[0]["dhash"], ops[1]["dhash"])
        self.assertEqual([(o["descarte"], o["repetida_de"]) for o in ops[:2]],
                         [("sobre_tope_nodos", None), ("sobre_tope_nodos", None)])
        self.assertEqual([o["svg_entrega"] for o in ops[:2]], [None, None])

    def test_with_detailed_a_tope_of_1_discards_nothing(self):
        with mock.patch.object(simplificar, "LOGO_TOPE_NODOS", 1):
            ops = procesar.procesar_grilla(png(grilla_con_anillos(1, 2)), "detailed", "clean")["opciones"]
        self.assertEqual([(o["descarte"], o["repetida_de"]) for o in ops[:2]], [(None, None), ("repetida", 1)])

    def test_rechazo_2a1_comes_before_sobre_tope_nodos(self):
        base = {"q": 1, "sin_simbolo": False, "dhash": "0" * 16,
                "raster": {"toca_corte": False, "toca_borde_ext": False},
                "simplificacion": {"llega": False}}
        o = procesar.descartar_repetidas([{**base, "vector": {"bbox_vector": [0, 0, 9, 9], "rechazo_2a1": True}}])
        self.assertEqual(o[0]["descarte"], "rechazo_2a1")
        o = procesar.descartar_repetidas([{**base, "vector": {"bbox_vector": [0, 0, 9, 9], "rechazo_2a1": False}}])
        self.assertEqual(o[0]["descarte"], "sobre_tope_nodos")

    def test_options_discarded_before_are_not_simplified(self):
        rgb = grilla_con_anillos(4)
        rgb[100:200, 50:350] = 0              # q1: 300x100, 3:1 -> rechazo_2a1
        rgb[150:350, C:C + 200] = 0           # q2: llega al borde izquierdo del cuadrante, que da al corte
        rgb[C + 150:C + 350, 0:200] = 0       # q3: llega al borde izquierdo de la grilla (exterior)
        with mock.patch.object(simplificar, "simplificar", wraps=simplificar.simplificar) as espia:
            ops = procesar.procesar_grilla(png(rgb), "simple", "clean")["opciones"]
        self.assertEqual([o["descarte"] for o in ops], ["rechazo_2a1", "toca_corte", "toca_borde_ext", None])
        self.assertEqual(espia.call_count, 1)
        self.assertIs(espia.call_args.args[1], ops[3]["svg"])
        for o in ops[:3]:
            self.assertIsNotNone(o["svg"])
            self.assertEqual((o["simplificacion"], o["svg_entrega"]), (None, None))
        self.assertIs(ops[3]["svg_entrega"], ops[3]["simplificacion"]["svg"])

    def test_detail_is_validated(self):
        with self.assertRaisesRegex(ValueError, "detail desconocido: 'otro'"):
            procesar.procesar_grilla(png(grilla_con_anillos(1)), "otro", "clean")
        with self.assertRaises(TypeError):
            procesar.procesar_grilla(png(grilla_con_anillos(1)))


if __name__ == "__main__":
    unittest.main()
