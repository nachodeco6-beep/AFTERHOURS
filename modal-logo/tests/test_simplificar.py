"""Tests de afterhours_logo/simplificar.py (pasos 4 y 4b-2 de W6) con figuras sinteticas. vtracer y resvg corren de
verdad. La prueba con los 29 simbolos de L0 que pasan de 300 nodos esta en el repo del laboratorio
(afterhours-ai/tests/test_w6_simplificar.py).

Con el anillo dentado (303 nodos) la escalera da 284, 266, 241, 200, 148 y 148 nodos: los topes y el margen se inyectan
entre esos valores para ejercitar cada rama (objetivo, margen, original en el margen, IoU) sin depender de L0.

    python -B -m unittest discover -s modal-logo/tests
"""

import io
import re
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


def caja_propia(*mascaras):
    xs0, ys0, xs1, ys1 = [], [], [], []
    for m in mascaras:
        ys, xs = np.nonzero(m)
        if len(xs):
            xs0.append(xs.min())
            ys0.append(ys.min())
            xs1.append(xs.max() + 1)
            ys1.append(ys.max() + 1)
    return int(min(xs0)), int(min(ys0)), int(max(xs1)), int(max(ys1))


def a_128_propio(svg, caja):
    """Cabecera reescrita por el test: viewBox en la caja y lado largo a 128 px (escrito a mano, no IOU_LADO)."""
    x0, y0, x1, y1 = caja
    w, h = x1 - x0, y1 - y0
    k = 128 / max(w, h)
    nuevo, n = re.subn(r'(<svg\b[^>]*?) width="\d+" height="\d+"',
                       rf'\1 width="{max(1, round(w * k))}" height="{max(1, round(h * k))}" viewBox="{x0} {y0} {w} {h}"',
                       svg, count=1)
    assert n == 1
    return nuevo


def iou_propia_128(svg_a, svg_b):
    """IoU con el mismo viewBox para los dos: la union de sus cajas de tinta, con el lado largo a 128 px."""
    caja = caja_propia(mascara_propia(svg_a), mascara_propia(svg_b))
    return round(iou_propia(mascara_propia(a_128_propio(svg_a, caja)), mascara_propia(a_128_propio(svg_b, caja))), 4)


def cuadrado(x0, y0, x1, y1, lado=100):
    return (f'<svg version="1.1" xmlns="http://www.w3.org/2000/svg" width="{lado}" height="{lado}">'
            f'<path d="M{x0} {y0} L{x1} {y0} L{x1} {y1} L{x0} {y1} Z" fill="#000000"/></svg>')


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
        self.assertEqual(simplificar.LOGO_TOPE_MARGEN, 330)
        self.assertEqual(simplificar.LOGO_TOPE_ROUGH, 1000)
        self.assertEqual(simplificar.IOU_MIN, 0.90)
        self.assertEqual(simplificar.IOU_LADO, 128)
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

    def test_the_ladder_of_the_fixture(self):
        r = simplificar.simplificar(self.recorte, self.svg, tope=1, margen=1)
        self.assertEqual([i["nodos"] for i in r["intentos"]], [284, 266, 241, 200, 148, 148])

    def test_at_the_tope_nothing_is_retraced(self):
        r = simplificar.simplificar(self.recorte, self.svg, tope=self.nodos)
        self.assertEqual((r["nivel"], r["nodos_antes"], r["nodos"], r["llega"], r["intentos"]),
                         (0, self.nodos, self.nodos, True, []))
        self.assertIs(r["svg"], self.svg)

    def test_with_the_real_tope_it_goes_down_to_300_or_less(self):
        # el original (303) entra en el margen de 330, pero el objetivo es 300: si un nivel llega, gana el nivel
        r = simplificar.simplificar(self.recorte, self.svg)
        self.assertTrue(r["llega"])
        self.assertEqual((r["nivel"], r["en_margen"]), (1, False))
        self.assertEqual(r["nodos_antes"], 303)
        self.assertLessEqual(nodos_propios(r["svg"]), 300)
        self.assertGreaterEqual(iou_propia_128(self.svg, r["svg"]), 0.90)

    def test_the_first_level_that_meets_both_conditions_is_kept(self):
        tope = self.nodos // 2
        r = simplificar.simplificar(self.recorte, self.svg, tope=tope)
        self.assertTrue(r["llega"])
        self.assertGreater(r["nivel"], 1)
        self.assertFalse(r["en_margen"])
        nodos = nodos_propios(r["svg"])
        iou = iou_propia_128(self.svg, r["svg"])
        self.assertLessEqual(nodos, tope)
        self.assertGreaterEqual(iou, 0.90)
        self.assertEqual((r["nodos"], r["iou"]), (nodos, iou))
        self.assertEqual(r["iou_nativa"], round(iou_propia(self.original, mascara_propia(r["svg"])), 4))
        self.assertEqual([i["nivel"] for i in r["intentos"]], list(range(1, r["nivel"] + 1)))
        for intento in r["intentos"][:-1]:
            # cada nivel anterior: se retraza de nuevo y falla alguna de las dos condiciones
            svg = simplificar.vectorizar_nivel(self.recorte, simplificar.NIVELES[intento["nivel"] - 1])
            n, i = nodos_propios(svg), iou_propia_128(self.svg, svg)
            self.assertEqual((intento["nodos"], intento["iou"]), (n, i))
            self.assertTrue(n > tope or i < 0.90, intento)
        self.assertEqual(r["intentos"][-1]["nodos"], nodos)

    def test_the_deciding_iou_is_at_128_px_and_the_native_one_is_a_datum(self):
        r = simplificar.simplificar(self.recorte, self.svg, tope=1, margen=1)
        distintas = 0
        for intento in r["intentos"]:
            svg = simplificar.vectorizar_nivel(self.recorte, simplificar.NIVELES[intento["nivel"] - 1])
            nativa = round(iou_propia(self.original, mascara_propia(svg)), 4)
            self.assertEqual((intento["iou"], intento["iou_nativa"]), (iou_propia_128(self.svg, svg), nativa), intento)
            distintas += intento["iou"] != nativa
        self.assertGreater(distintas, 0)   # si nunca difieren, este test no distingue la IoU a 128 de la nativa

    def test_a_level_exactly_at_the_tope_is_accepted(self):
        primero = simplificar.simplificar(self.recorte, self.svg, tope=1)["intentos"][0]
        r = simplificar.simplificar(self.recorte, self.svg, tope=primero["nodos"])
        self.assertEqual((r["nivel"], r["nodos"], r["llega"]), (1, primero["nodos"], True))

    def test_the_iou_threshold_can_block_a_level_under_the_tope(self):
        tope = self.nodos // 2
        r = simplificar.simplificar(self.recorte, self.svg, tope=tope, margen=tope, iou_min=0.999)
        self.assertFalse(r["llega"])
        self.assertTrue(any(i["nodos"] <= tope for i in r["intentos"]))

    def test_when_no_level_reaches_there_is_no_svg_and_all_six_were_tried(self):
        r = simplificar.simplificar(self.recorte, self.svg, tope=1, margen=1)
        self.assertEqual((r["nivel"], r["nodos"], r["iou"], r["llega"], r["svg"], r["en_margen"]),
                         (None, None, None, False, None, False))
        self.assertEqual([i["nivel"] for i in r["intentos"]], [1, 2, 3, 4, 5, 6])
        self.assertEqual([i["escala"] for i in r["intentos"]], [1.0, 1.0, 1.0, 0.75, 0.5, 0.5])

    # ----- Margen (4b-2): solo si ningun nivel llega al objetivo. ----- #
    def test_the_target_wins_over_an_earlier_level_inside_the_margin(self):
        # nivel 1: 284 (dentro del margen, fuera del objetivo); nivel 2: 266 = objetivo
        r = simplificar.simplificar(self.recorte, self.svg, tope=266, margen=284)
        self.assertEqual((r["nivel"], r["nodos"], r["en_margen"], r["llega"]), (2, 266, False, True))
        self.assertEqual([i["nivel"] for i in r["intentos"]], [1, 2])

    def test_the_original_inside_the_margin_is_the_first_candidate(self):
        r = simplificar.simplificar(self.recorte, self.svg, tope=1)   # margen real 330 >= 303
        self.assertEqual((r["nivel"], r["nodos"], r["iou"], r["en_margen"], r["llega"]), (0, 303, 1.0, True, True))
        self.assertIs(r["svg"], self.svg)
        self.assertEqual([i["nivel"] for i in r["intentos"]], [1, 2, 3, 4, 5, 6])

    def test_the_original_exactly_at_the_margin_is_accepted(self):
        r = simplificar.simplificar(self.recorte, self.svg, tope=1, margen=303)
        self.assertEqual((r["nivel"], r["en_margen"]), (0, True))
        self.assertIs(r["svg"], self.svg)

    def test_the_margin_keeps_the_first_level_not_the_best(self):
        r = simplificar.simplificar(self.recorte, self.svg, tope=1, margen=302)
        self.assertEqual((r["nivel"], r["nodos"], r["en_margen"], r["llega"]), (1, 284, True, True))
        nuevo = simplificar.vectorizar_nivel(self.recorte, simplificar.NIVELES[0])
        self.assertEqual(r["svg"], nuevo)
        self.assertEqual(r["iou"], iou_propia_128(self.svg, nuevo))

    def test_a_level_exactly_at_the_margin_is_accepted(self):
        r = simplificar.simplificar(self.recorte, self.svg, tope=1, margen=266)
        self.assertEqual((r["nivel"], r["nodos"], r["en_margen"]), (2, 266, True))

    def test_the_margin_also_needs_the_iou(self):
        r = simplificar.simplificar(self.recorte, self.svg, tope=1, margen=302, iou_min=0.9995)
        self.assertEqual((r["nivel"], r["llega"], r["svg"], r["en_margen"]), (None, False, None, False))
        self.assertTrue(all(i["nodos"] <= 302 for i in r["intentos"]))

    def test_the_iou_can_block_a_level_inside_the_margin(self):
        # iou_min entre la IoU del nivel 2 (0,9982) y la del 1 (0,9991): el 1 no entra al margen por nodos y el 2 por IoU
        r = simplificar.simplificar(self.recorte, self.svg, tope=1, margen=266, iou_min=0.9985)
        self.assertEqual([i["nodos"] <= 266 for i in r["intentos"][:2]], [False, True])
        self.assertTrue(r["intentos"][1]["iou"] < 0.9985 <= r["intentos"][0]["iou"])
        self.assertFalse(r["llega"])

    def test_a_half_scale_level_comes_back_to_the_crop_size(self):
        svg = simplificar.vectorizar_nivel(self.recorte, simplificar.NIVELES[4])
        mask = mascara_propia(svg)
        self.assertEqual(mask.shape, self.recorte.shape)
        self.assertIn('width="300" height="300"', svg)
        self.assertGreaterEqual(iou_propia(self.original, mask), 0.95)
        self.assertLess(nodos_propios(svg), nodos_propios(simplificar.vectorizar_nivel(self.recorte,
                                                                                         simplificar.NIVELES[2])))


class IouA128(unittest.TestCase):
    def test_the_box_goes_to_a_long_side_of_128(self):
        self.assertIn('width="128" height="128" viewBox="10 10 80 80"',
                      simplificar.svg_en_caja(cuadrado(10, 10, 50, 50), (10, 10, 90, 90)))
        self.assertIn('width="128" height="64" viewBox="0 0 80 40"', simplificar.svg_en_caja(cuadrado(0, 0, 9, 9),
                                                                                           (0, 0, 80, 40)))
        self.assertIn('width="64" height="128" viewBox="0 0 40 80"', simplificar.svg_en_caja(cuadrado(0, 0, 9, 9),
                                                                                           (0, 0, 40, 80)))

    def test_the_box_is_the_union_and_does_not_cut_the_second_one(self):
        a, b = cuadrado(10, 10, 50, 50), cuadrado(30, 30, 90, 90)
        ma, mb = mascara_propia(a), mascara_propia(b)
        self.assertEqual(simplificar.caja_union(ma, mb), (10, 10, 90, 90))
        # a 128 px con la caja (10, 10, 90, 90): A va de 0 a 64 y B de 32 a 128 -> 32^2 / (64^2 + 96^2 - 32^2)
        self.assertEqual(simplificar.iou_a_lado(a, b, ma, mb), round(1024 / 12288, 4))
        self.assertEqual(simplificar.iou_a_lado(a, b, ma, mb), iou_propia_128(a, b))

    def test_without_ink_there_is_no_iou(self):
        vacio = '<svg version="1.1" xmlns="http://www.w3.org/2000/svg" width="100" height="100"></svg>'
        m = mascara_propia(vacio)
        self.assertIsNone(simplificar.caja_union(m, m))
        self.assertIsNone(simplificar.iou_a_lado(vacio, vacio, m, m))


class SinSimplificar(unittest.TestCase):
    """Logos rough (D28.11): no se vuelven a trazar; tope 1.000."""

    @classmethod
    def setUpClass(cls):
        cls.svg = procesar.vectorizar(anillo())

    def test_under_the_rough_tope_it_is_the_same_svg(self):
        r = simplificar.sin_simplificar(self.svg)
        self.assertEqual((r["nivel"], r["nodos_antes"], r["nodos"], r["llega"], r["intentos"], r["en_margen"]),
                         (0, 303, 303, True, [], False))
        self.assertIs(r["svg"], self.svg)

    def test_exactly_at_the_tope_it_is_delivered_and_one_over_it_is_not(self):
        self.assertTrue(simplificar.sin_simplificar(self.svg, tope=303)["llega"])
        r = simplificar.sin_simplificar(self.svg, tope=302)
        self.assertEqual((r["nivel"], r["nodos_antes"], r["nodos"], r["llega"], r["svg"], r["intentos"]),
                         (None, 303, None, False, None, []))

    def test_the_default_tope_is_the_rough_one(self):
        with mock.patch.object(simplificar, "LOGO_TOPE_ROUGH", 303):
            self.assertTrue(simplificar.sin_simplificar(self.svg)["llega"])
        with mock.patch.object(simplificar, "LOGO_TOPE_ROUGH", 302):
            self.assertFalse(simplificar.sin_simplificar(self.svg)["llega"])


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

    def test_one_inside_the_margin_is_delivered_in_the_grid(self):
        with mock.patch.object(simplificar, "LOGO_TOPE_NODOS", 1):
            o = procesar.procesar_grilla(png(grilla_con_anillos(1)), "simple", "clean")["opciones"][0]
        s = o["simplificacion"]
        self.assertEqual((o["descarte"], s["nivel"], s["en_margen"]), (None, 0, True))
        self.assertIs(o["svg_entrega"], o["svg"])

    def test_one_that_does_not_reach_is_discarded_and_is_not_a_reference(self):
        with mock.patch.object(simplificar, "LOGO_TOPE_NODOS", 1), mock.patch.object(simplificar, "LOGO_TOPE_MARGEN", 1):
            ops = procesar.procesar_grilla(png(grilla_con_anillos(1, 2)), "simple", "clean")["opciones"]
        self.assertEqual(ops[0]["dhash"], ops[1]["dhash"])
        self.assertEqual([(o["descarte"], o["repetida_de"]) for o in ops[:2]],
                         [("sobre_tope_nodos", None), ("sobre_tope_nodos", None)])
        self.assertEqual([o["svg_entrega"] for o in ops[:2]], [None, None])

    def test_with_detailed_a_tope_of_1_discards_nothing(self):
        with mock.patch.object(simplificar, "LOGO_TOPE_NODOS", 1), mock.patch.object(simplificar, "LOGO_TOPE_MARGEN", 1):
            ops = procesar.procesar_grilla(png(grilla_con_anillos(1, 2)), "detailed", "clean")["opciones"]
        self.assertEqual([(o["descarte"], o["repetida_de"]) for o in ops[:2]], [(None, None), ("repetida", 1)])

    # ----- rough (4b-2): sin simplificar, tope 1.000, solo en simple. ----- #
    def test_rough_delivers_the_trace_untouched_over_300(self):
        with mock.patch.object(simplificar, "simplificar", wraps=simplificar.simplificar) as clean, \
                mock.patch.object(simplificar, "sin_simplificar", wraps=simplificar.sin_simplificar) as rough:
            o = procesar.procesar_grilla(png(grilla_con_anillos(1)), "simple", "rough")["opciones"][0]
        self.assertEqual((clean.call_count, rough.call_count), (0, 1))
        self.assertEqual((o["descarte"], o["textura"]), (None, "rough"))
        self.assertEqual((o["simplificacion"]["nivel"], o["simplificacion"]["intentos"]), (0, []))
        self.assertIs(o["svg_entrega"], o["svg"])
        self.assertEqual(nodos_propios(o["svg_entrega"]), 303)

    def test_rough_over_its_tope_is_discarded_and_is_not_a_reference(self):
        with mock.patch.object(simplificar, "LOGO_TOPE_ROUGH", 302):
            ops = procesar.procesar_grilla(png(grilla_con_anillos(1, 2)), "simple", "rough")["opciones"]
        self.assertEqual(ops[0]["dhash"], ops[1]["dhash"])
        self.assertEqual([(o["descarte"], o["repetida_de"], o["svg_entrega"]) for o in ops[:2]],
                         [("sobre_tope_nodos", None, None), ("sobre_tope_nodos", None, None)])
        with mock.patch.object(simplificar, "LOGO_TOPE_ROUGH", 303):
            ops = procesar.procesar_grilla(png(grilla_con_anillos(1, 2)), "simple", "rough")["opciones"]
        self.assertEqual([(o["descarte"], o["repetida_de"]) for o in ops[:2]], [(None, None), ("repetida", 1)])
        self.assertIs(ops[0]["svg_entrega"], ops[0]["svg"])

    def test_rough_with_detailed_has_no_tope(self):
        with mock.patch.object(simplificar, "LOGO_TOPE_ROUGH", 1):
            o = procesar.procesar_grilla(png(grilla_con_anillos(1)), "detailed", "rough")["opciones"][0]
        self.assertEqual((o["descarte"], o["simplificacion"]), (None, None))
        self.assertIs(o["svg_entrega"], o["svg"])

    def test_rechazo_2a1_comes_before_sobre_tope_nodos(self):
        base = {"q": 1, "sin_simbolo": False, "dhash": "0" * 16,
                "raster": {"toca_corte": False, "toca_borde_ext": False},
                "simplificacion": {"llega": False}}
        o = procesar.descartar_repetidas([{**base, "vector": {"bbox_vector": [0, 0, 9, 9], "rechazo_2a1": True}}])
        self.assertEqual(o[0]["descarte"], "rechazo_2a1")
        o = procesar.descartar_repetidas([{**base, "vector": {"bbox_vector": [0, 0, 9, 9], "rechazo_2a1": False}}])
        self.assertEqual(o[0]["descarte"], "sobre_tope_nodos")

    def test_a_discarded_one_does_not_make_a_later_twin_a_repeat(self):
        # el caso que en el paso 4 cubria c05 de L0 (q1 sobre el tope, q3 entregable a <= 5 bits): con el margen del
        # 4b-2, c05 q1 llega y L0 ya no tiene este orden, asi que se fija aca
        base = {"sin_simbolo": False, "dhash": "0" * 16, "raster": {"toca_corte": False, "toca_borde_ext": False},
                "vector": {"bbox_vector": [0, 0, 9, 9], "rechazo_2a1": False}}
        ops = procesar.descartar_repetidas([{**base, "q": 1, "simplificacion": {"llega": False}},
                                            {**base, "q": 2, "simplificacion": {"llega": True}},
                                            {**base, "q": 3, "simplificacion": {"llega": True}}])
        self.assertEqual([(o["descarte"], o["repetida_de"]) for o in ops],
                         [("sobre_tope_nodos", None), (None, None), ("repetida", 2)])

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
