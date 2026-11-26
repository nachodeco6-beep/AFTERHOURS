"""Tests de afterhours_logo/procesar.py con grillas sinteticas (numpy + Pillow). vtracer y resvg corren de verdad: son
deterministas, no modelos. La paridad con L0 sobre las 35 grillas reales esta en el repo del laboratorio
(afterhours-ai/tests/test_w6_procesar.py).

    python -B -m unittest discover -s modal-logo/tests
"""

import io
import sys
import unittest
from pathlib import Path

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from afterhours_logo import procesar  # noqa: E402

C = procesar.CUAD_PX
ORIGEN = {1: (0, 0), 2: (C, 0), 3: (0, C), 4: (C, C)}  # (x, y) de cada cuadrante en la grilla


def grilla(*figuras, lado=procesar.GRILLA_PX):
    """RGB blanco con rectangulos negros: cada figura es (q, x0, y0, x1, y1) en coordenadas del cuadrante."""
    rgb = np.full((lado, lado, 3), 255, dtype=np.uint8)
    for q, x0, y0, x1, y1 in figuras:
        ox, oy = ORIGEN[q]
        rgb[oy + y0:oy + y1, ox + x0:ox + x1] = 0
    return rgb


def png(rgb):
    buffer = io.BytesIO()
    Image.fromarray(rgb, "RGB").save(buffer, format="PNG")
    return buffer.getvalue()


def jpeg(rgb):
    buffer = io.BytesIO()
    Image.fromarray(rgb, "RGB").save(buffer, format="JPEG", quality=95)
    return buffer.getvalue()


def opcion(q, dhash="0000000000000000", sin_simbolo=False, toca_corte=False, toca_borde_ext=False, rechazo=False):
    """Una opcion armada a mano, para descartar_repetidas."""
    return {"q": q, "sin_simbolo": sin_simbolo, "dhash": None if sin_simbolo else dhash,
            "raster": {"toca_corte": toca_corte, "toca_borde_ext": toca_borde_ext},
            "vector": None if sin_simbolo else {"bbox_vector": [0, 0, 10, 10], "rechazo_2a1": rechazo}}


def con_bits(n):
    """dHash con los n bits mas bajos prendidos: a n bits de 0."""
    return f"{(1 << n) - 1:016x}"


class Grilla(unittest.TestCase):
    def test_a_grid_that_is_not_1024_is_an_error(self):
        with self.assertRaisesRegex(ValueError, "la grilla mide 1000x1000, se esperaba 1024x1024"):
            procesar.procesar_grilla(png(grilla(lado=1000)), "simple", "clean")

    def test_quadrant_order_and_empty_quadrants(self):
        salida = procesar.procesar_grilla(png(grilla((3, 180, 200, 330, 320))), "simple", "clean")
        ops = salida["opciones"]
        self.assertEqual([o["q"] for o in ops], [1, 2, 3, 4])
        self.assertEqual([o["sin_simbolo"] for o in ops], [True, True, False, True])
        self.assertEqual(ops[2]["raster"]["bbox"], [180, 200, 330, 320])
        self.assertTrue(salida["mal_formada"])  # tres cuadrantes vacios
        for o in (ops[0], ops[1], ops[3]):
            self.assertTrue(o["raster"]["vacio"])
            self.assertEqual((o["svg"], o["dhash"], o["vector"], o["recorte"]), (None, None, None, None))
            self.assertEqual(o["descarte"], "sin_simbolo")
        self.assertIsNone(ops[2]["descarte"])
        self.assertRegex(ops[2]["dhash"], r"^[0-9a-f]{16}$")
        self.assertIn("<svg", ops[2]["svg"])

    def test_four_symbols_and_the_crop_has_the_margin(self):
        salida = procesar.procesar_grilla(png(grilla((1, 150, 150, 350, 350), (2, 180, 200, 330, 320),
                                                     (3, 100, 200, 400, 330), (4, 200, 100, 330, 400))), "simple", "clean")
        self.assertFalse(salida["mal_formada"])
        ops = salida["opciones"]
        self.assertEqual([o["vector"]["caso"] for o in ops], ["cuadrado", "cuadrado", "ancho", "alto"])
        # 200x200 de tinta con 8 % de margen (16 px) por lado
        self.assertEqual(ops[0]["recorte"].shape, (232, 232))
        self.assertEqual(int((ops[0]["recorte"] == 0).sum()), 200 * 200)

    def test_specks_under_16_px_stay_out_of_the_box(self):
        rgb = grilla((1, 150, 150, 350, 350))
        rgb[60:63, 60:65] = 0  # 15 px: mota
        o = procesar.procesar_grilla(png(rgb), "simple", "clean")["opciones"][0]
        self.assertEqual(o["raster"]["motas"], 1)
        self.assertEqual(o["raster"]["bbox"], [150, 150, 350, 350])
        rgb[60:64, 60:64] = 0  # 16 px: ya no es mota
        o = procesar.procesar_grilla(png(rgb), "simple", "clean")["opciones"][0]
        self.assertEqual(o["raster"]["motas"], 0)
        self.assertEqual(o["raster"]["bbox"], [60, 60, 350, 350])

    def test_png_and_jpeg_of_the_same_grid_are_both_accepted(self):
        rgb = grilla((1, 150, 150, 350, 350), (2, 100, 200, 400, 330))
        a, b = procesar.procesar_grilla(png(rgb), "simple", "clean"), procesar.procesar_grilla(jpeg(rgb), "simple", "clean")
        for x, y in zip(a["opciones"], b["opciones"]):
            self.assertEqual((x["sin_simbolo"], x["descarte"]), (y["sin_simbolo"], y["descarte"]))
            if not x["sin_simbolo"]:
                self.assertEqual(x["vector"]["caso"], y["vector"]["caso"])
                self.assertLessEqual(procesar.hamming(int(x["dhash"], 16), int(y["dhash"], 16)), 5)


class Proporcion(unittest.TestCase):
    def test_case_cut_at_1_5(self):
        self.assertEqual(procesar.proporcion(150, 100), (1.5, "cuadrado"))
        self.assertEqual(procesar.proporcion(100, 150), (1.5, "cuadrado"))
        self.assertEqual(procesar.proporcion(151, 100)[1], "ancho")
        self.assertEqual(procesar.proporcion(100, 151)[1], "alto")

    def test_rejection_above_2_to_1_on_the_vector_mask(self):
        def rect(ancho, alto):
            mask = np.zeros((alto + 40, ancho + 40), dtype=bool)
            mask[20:20 + alto, 20:20 + ancho] = True
            return procesar.medir_mascara(mask)
        self.assertEqual((rect(200, 100)["proporcion"], rect(200, 100)["rechazo_2a1"]), (2.0, False))
        self.assertEqual((rect(201, 100)["caso"], rect(201, 100)["rechazo_2a1"]), ("ancho", True))
        self.assertEqual((rect(100, 201)["caso"], rect(100, 201)["rechazo_2a1"]), ("alto", True))

    def test_a_2_to_1_symbol_is_rejected_end_to_end(self):
        o = procesar.procesar_grilla(png(grilla((1, 100, 200, 400, 300))), "simple", "clean")["opciones"][0]
        self.assertTrue(o["vector"]["rechazo_2a1"])
        self.assertEqual(o["descarte"], "rechazo_2a1")


class Bordes(unittest.TestCase):
    def test_touching_the_inner_cut_is_discarded(self):
        # q1: el borde derecho (x = 511) y el de abajo dan al corte de la grilla
        salida = procesar.procesar_grilla(png(grilla((1, 300, 150, C, 350), (2, 150, 150, 350, 350))), "simple", "clean")
        o = salida["opciones"][0]
        self.assertTrue(o["raster"]["toca_corte"])
        self.assertFalse(o["raster"]["toca_borde_ext"])
        self.assertEqual(o["descarte"], "toca_corte")
        self.assertTrue(salida["mal_formada"])

    def test_touching_the_outer_border_is_discarded(self):
        o = procesar.procesar_grilla(png(grilla((1, 0, 150, 200, 350))), "simple", "clean")["opciones"][0]
        self.assertTrue(o["raster"]["toca_borde_ext"])
        self.assertFalse(o["raster"]["toca_corte"])
        self.assertEqual(o["descarte"], "toca_borde_ext")

    def test_a_symbol_away_from_the_band_is_kept(self):
        # a 6 px del borde: fuera de la banda (CORTE_BANDA = 6)
        o = procesar.procesar_grilla(png(grilla((1, 300, 150, C - 6, 350))), "simple", "clean")["opciones"][0]
        self.assertEqual((o["raster"]["corte_px"], o["raster"]["toca_corte"]), (0, False))
        self.assertIsNone(o["descarte"])


class Descarte(unittest.TestCase):
    def test_5_bits_is_repeated_and_6_is_not(self):
        ops = procesar.descartar_repetidas([opcion(1, con_bits(0)), opcion(2, con_bits(5)), opcion(3, con_bits(6))])
        self.assertEqual([(o["descarte"], o["repetida_de"]) for o in ops], [(None, None), ("repetida", 1), (None, None)])

    def test_order_is_q1_to_q4_and_the_first_one_stays(self):
        ops = procesar.descartar_repetidas([opcion(1, con_bits(10)), opcion(2, con_bits(0)), opcion(3, con_bits(2)),
                                            opcion(4, con_bits(12))])
        self.assertEqual([(o["descarte"], o["repetida_de"]) for o in ops],
                         [(None, None), (None, None), ("repetida", 2), ("repetida", 1)])

    def test_discarded_options_are_not_a_reference(self):
        for motivo, kw in (("toca_corte", {"toca_corte": True}), ("toca_borde_ext", {"toca_borde_ext": True}),
                           ("rechazo_2a1", {"rechazo": True})):
            ops = procesar.descartar_repetidas([opcion(1, con_bits(0), **kw), opcion(2, con_bits(0))])
            self.assertEqual([o["descarte"] for o in ops], [motivo, None], motivo)

    def test_the_first_reason_wins(self):
        o = procesar.descartar_repetidas([opcion(1, toca_corte=True, toca_borde_ext=True, rechazo=True)])[0]
        self.assertEqual(o["descarte"], "toca_corte")
        o = procesar.descartar_repetidas([opcion(1, toca_borde_ext=True, rechazo=True)])[0]
        self.assertEqual(o["descarte"], "toca_borde_ext")
        o = procesar.descartar_repetidas([opcion(1, sin_simbolo=True), opcion(2)])
        self.assertEqual([x["descarte"] for x in o], ["sin_simbolo", None])
        sin_caja = opcion(1)
        sin_caja["vector"]["bbox_vector"] = None
        self.assertEqual(procesar.descartar_repetidas([sin_caja])[0]["descarte"], "sin_simbolo")

    def test_the_input_is_not_modified(self):
        ops = [opcion(1), opcion(2)]
        procesar.descartar_repetidas(ops)
        self.assertNotIn("descarte", ops[0])

    def test_two_identical_symbols_in_a_real_grid(self):
        ops = procesar.procesar_grilla(png(grilla((1, 150, 150, 350, 350), (2, 150, 150, 350, 350),
                                                  (3, 110, 180, 390, 340))), "simple", "clean")["opciones"]  # 280x160: 1,75
        self.assertEqual(ops[0]["dhash"], ops[1]["dhash"])
        self.assertEqual([(o["descarte"], o["repetida_de"]) for o in ops],
                         [(None, None), ("repetida", 1), (None, None), ("sin_simbolo", None)])


class Textura(unittest.TestCase):
    """W6 paso 4b-1: el `texture` del logo llega a cada opcion como `textura` (lo que el paso 7 le pasa a normalizar)."""

    DATOS = png(grilla((1, 150, 150, 350, 350), (2, 180, 200, 330, 320), (4, 160, 190, 340, 330)))

    def test_every_option_carries_the_texture_of_the_logo(self):
        for texture in ("clean", "rough"):
            for detail in ("simple", "detailed"):
                with self.subTest(texture=texture, detail=detail):
                    ops = procesar.procesar_grilla(self.DATOS, detail, texture)["opciones"]
                    self.assertEqual([o["textura"] for o in ops], [texture] * 4)

    def test_the_texture_changes_nothing_else_in_this_step(self):
        # Que rough no se simplifique es el paso 4b-2: aca solo se lleva el dato.
        clean = procesar.procesar_grilla(self.DATOS, "simple", "clean")
        rough = procesar.procesar_grilla(self.DATOS, "simple", "rough")
        self.assertEqual(clean["mal_formada"], rough["mal_formada"])
        for a, b in zip(clean["opciones"], rough["opciones"]):
            self.assertEqual(set(a), set(b))
            for clave in ("q", "svg", "svg_entrega", "dhash", "descarte", "repetida_de", "sin_simbolo", "vector", "raster"):
                self.assertEqual(a[clave], b[clave], clave)

    def test_the_texture_of_an_option_is_what_normalizar_writes(self):
        from afterhours_logo import editable
        o = next(o for o in procesar.procesar_grilla(self.DATOS, "simple", "rough")["opciones"] if o["descarte"] is None)
        svg = editable.normalizar(o["svg_entrega"], caso=o["vector"]["caso"], dhash=o["dhash"], textura=o["textura"])
        self.assertIn('data-ah-textura="rough"', svg)
        self.assertEqual(editable.svg_editable(svg), [])

    def test_texture_is_validated(self):
        for malo in ("smooth", "Rough", "", None):
            with self.subTest(texture=malo):
                with self.assertRaisesRegex(ValueError, f"texture desconocida: {malo!r}"):
                    procesar.procesar_grilla(self.DATOS, "simple", malo)
        with self.assertRaises(TypeError):
            procesar.procesar_grilla(self.DATOS, "simple")


if __name__ == "__main__":
    unittest.main()
