"""Tests de afterhours_logo/pedidos.py y servicio.py (paso 7 de W6): el parseo de los pedidos de /generar y /procesar
(cada 400 con su codigo) y /procesar de punta a punta con grillas sinteticas (vtracer, resvg, normalizar y la version
chica corren de verdad). El tope de svg_editable segun el logo: 330 en simple+clean, 1.000 en simple+rough, sin tope en
detailed (Santino, 26/11). Los numeros esperados estan escritos a mano, no salen de las constantes del codigo.

    python -B -m unittest discover -s modal-logo/tests
"""

import base64
import io
import json
import sys
import unittest
from pathlib import Path
from unittest import mock

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from afterhours_logo import editable, pedidos, procesar, servicio  # noqa: E402
from test_simplificar import anillo  # noqa: E402

C = procesar.CUAD_PX
NODOS_385 = 385   # anillo de 90 dientes: entre el tope de clean (330) y el de rough (1.000)


def grilla(figuras, lado=1024):
    """RGB blanco con figuras (array L) pegadas a 106 px del borde de su cuadrante: {q: figura}."""
    rgb = np.full((lado, lado, 3), 255, dtype=np.uint8)
    for q, figura in figuras.items():
        ox, oy = ((q - 1) % 2) * C + 106, ((q - 1) // 2) * C + 106
        h, w = figura.shape
        rgb[oy:oy + h, ox:ox + w] = figura[..., None]
    return rgb


def codificar(rgb, formato="PNG"):
    buffer = io.BytesIO()
    Image.fromarray(rgb, "RGB").save(buffer, format=formato)
    return buffer.getvalue()


def b64(datos):
    return base64.b64encode(datos).decode("ascii")


def cuerpo(obj):
    return json.dumps(obj).encode("utf-8")


def cuadrado(lado=200):
    figura = np.full((300, 300), 255, dtype=np.uint8)
    figura[50:50 + lado, 50:50 + lado] = 0
    return figura


GRILLA = codificar(grilla({1: anillo(dientes=90), 4: cuadrado()}))


def codigo(fn, *args):
    try:
        fn(*args)
    except pedidos.ErrorPedido as e:
        return e.codigo
    return None


class LeerJson(unittest.TestCase):
    def test_a_body_over_8_mib_is_rejected(self):
        self.assertEqual(codigo(pedidos.leer_json, b" " * (8 * 2 ** 20 + 1)), "cuerpo_grande")
        self.assertEqual(codigo(pedidos.leer_json, b"{}" + b" " * (8 * 2 ** 20 - 2)), None)

    def test_not_json_not_utf8_or_not_an_object(self):
        self.assertEqual(codigo(pedidos.leer_json, b"{prompt: 1}"), "json")
        self.assertEqual(codigo(pedidos.leer_json, b"\xff\xfe"), "json")
        self.assertEqual(codigo(pedidos.leer_json, b"[1, 2]"), "no_objeto")
        self.assertEqual(codigo(pedidos.leer_json, b'"prompt"'), "no_objeto")


class CodigoLog(unittest.TestCase):
    def test_only_campo_extra_loses_the_key_and_everything_else_is_as_is(self):
        self.assertEqual(pedidos.codigo_log("campo_extra:MARCA_SECRETA"), "campo_extra")
        self.assertEqual(pedidos.codigo_log("campo_extra:"), "campo_extra")
        for codigo_ in ("campo_extra", "falta:prompt", "tipo:par", "json", "prompt_largo", "glifo_faltante", None):
            self.assertEqual(pedidos.codigo_log(codigo_), codigo_)
        e = pedidos.ErrorPedido("campo_extra:x", "campo desconocido 'x'")
        self.assertEqual(e.respuesta()["error"], "campo_extra:x")   # la respuesta no cambia


class LeerGenerar(unittest.TestCase):
    def test_the_prompt_is_required_and_alone(self):
        self.assertEqual(codigo(pedidos.leer_generar, {}), "falta:prompt")
        self.assertEqual(codigo(pedidos.leer_generar, {"prompt": "a lamp", "seed": 1}), "campo_extra:seed")

    def test_type_and_empty(self):
        self.assertEqual(codigo(pedidos.leer_generar, {"prompt": 5}), "tipo:prompt")
        self.assertEqual(codigo(pedidos.leer_generar, {"prompt": None}), "tipo:prompt")
        self.assertEqual(codigo(pedidos.leer_generar, {"prompt": ""}), "prompt_vacio")
        self.assertEqual(codigo(pedidos.leer_generar, {"prompt": " \n\t"}), "prompt_vacio")

    def test_2048_characters_pass_and_2049_do_not(self):
        self.assertEqual(pedidos.leer_generar({"prompt": "a" * 2048}), "a" * 2048)
        self.assertEqual(codigo(pedidos.leer_generar, {"prompt": "a" * 2049}), "prompt_largo")
        # caracteres, no bytes: 2048 enes con tilde (4096 bytes) entran
        self.assertEqual(pedidos.leer_generar({"prompt": "ñ" * 2048}), "ñ" * 2048)

    def test_the_prompt_is_returned_as_is(self):
        self.assertEqual(pedidos.leer_generar({"prompt": "  2x2 grid. Subject: a lamp.  "}),
                         "  2x2 grid. Subject: a lamp.  ")


class LeerProcesar(unittest.TestCase):
    BIEN = {"imagen": b64(GRILLA), "detail": "simple", "texture": "clean"}

    def con(self, **cambios):
        return {**self.BIEN, **cambios}

    def test_each_missing_field_and_an_extra_one(self):
        for campo in ("imagen", "detail", "texture"):
            obj = dict(self.BIEN)
            del obj[campo]
            self.assertEqual(codigo(servicio.leer_procesar, obj), f"falta:{campo}")
        self.assertEqual(codigo(servicio.leer_procesar, self.con(color="#ff0000")), "campo_extra:color")

    def test_types(self):
        self.assertEqual(codigo(servicio.leer_procesar, self.con(imagen=123)), "tipo:imagen")
        self.assertEqual(codigo(servicio.leer_procesar, self.con(detail=["simple"])), "tipo:detail")
        self.assertEqual(codigo(servicio.leer_procesar, self.con(texture=None)), "tipo:texture")

    def test_unknown_detail_or_texture(self):
        self.assertEqual(codigo(servicio.leer_procesar, self.con(detail="medium")), "detail")
        self.assertEqual(codigo(servicio.leer_procesar, self.con(detail="Simple")), "detail")
        self.assertEqual(codigo(servicio.leer_procesar, self.con(texture="smooth")), "texture")
        self.assertEqual(codigo(servicio.leer_procesar, self.con(texture="ROUGH")), "texture")

    def test_broken_base64(self):
        bien = b64(GRILLA)
        for roto in ("", "!!!!", "abc", bien[:-1], bien[:100] + "\n" + bien[100:], bien.replace("A", "*", 1)):
            self.assertEqual(codigo(servicio.leer_procesar, self.con(imagen=roto)), "base64", roto[:20])

    def test_not_an_image_or_not_png_or_jpeg(self):
        self.assertEqual(codigo(servicio.leer_procesar, self.con(imagen=b64(b"hola, no soy una imagen"))), "imagen")
        gif = codificar(grilla({1: cuadrado()}), "GIF")
        self.assertEqual(codigo(servicio.leer_procesar, self.con(imagen=b64(gif))), "imagen")
        self.assertEqual(codigo(servicio.leer_procesar, self.con(imagen=b64(GRILLA[:2000]))), "imagen")

    def test_a_grid_that_is_not_1024(self):
        for lado in (512, 1023, 1025):
            chica = codificar(np.full((lado, lado, 3), 255, dtype=np.uint8))
            self.assertEqual(codigo(servicio.leer_procesar, self.con(imagen=b64(chica))), "tamano", lado)

    def test_png_and_jpeg_of_1024_pass(self):
        datos, detail, texture = servicio.leer_procesar(self.BIEN)
        self.assertEqual((datos, detail, texture), (GRILLA, "simple", "clean"))
        jpeg = codificar(grilla({1: cuadrado()}), "JPEG")
        self.assertEqual(servicio.leer_procesar(self.con(imagen=b64(jpeg), texture="rough"))[0], jpeg)

    def test_a_bad_request_is_a_400_with_code_and_detail(self):
        status, payload = servicio.atender_procesar(b"no es json")
        self.assertEqual((status, payload["error"]), (400, "json"))
        status, payload = servicio.atender_procesar(cuerpo(self.con(detail="rico")))
        self.assertEqual(status, 400)
        self.assertEqual(sorted(payload), ["detalle", "error"])
        self.assertEqual(payload["error"], "detail")


class TopeNodos(unittest.TestCase):
    def test_the_three_combinations(self):
        self.assertEqual(servicio.tope_nodos("simple", "clean"), 330)
        self.assertEqual(servicio.tope_nodos("simple", "rough"), 1000)
        self.assertIsNone(servicio.tope_nodos("detailed", "clean"))
        self.assertIsNone(servicio.tope_nodos("detailed", "rough"))

    def test_unknown_values_are_an_error(self):
        with self.assertRaises(ValueError):
            servicio.tope_nodos("medium", "clean")
        with self.assertRaises(ValueError):
            servicio.tope_nodos("simple", "smooth")


class Procesar(unittest.TestCase):
    """/procesar de punta a punta con un anillo de 385 nodos en q1 y un cuadrado en q4, en las 3 combinaciones."""

    COMBOS = {("simple", "clean"): 330, ("simple", "rough"): 1000, ("detailed", "clean"): None}

    @classmethod
    def setUpClass(cls):
        cls.salidas, cls.topes_usados = {}, {}
        original = editable.svg_editable
        for (detail, texture) in cls.COMBOS:
            llamadas = []

            def espia(svg, *args, **kwargs):
                llamadas.append((args, kwargs))
                return original(svg, *args, **kwargs)

            with mock.patch.object(editable, "svg_editable", side_effect=espia):
                cls.salidas[detail, texture] = servicio.atender_procesar(
                    cuerpo({"imagen": b64(GRILLA), "detail": detail, "texture": texture}))
            cls.topes_usados[detail, texture] = [k for a, k in llamadas if "tope_nodos" in k or a]

    def test_the_fixture(self):
        svg = procesar.vectorizar(anillo(dientes=90))
        self.assertEqual(sum(procesar.contar_nodos(d) for d in procesar.paths_de(svg)), NODOS_385)

    def test_status_200_and_four_options_in_order(self):
        for combo, (status, payload) in self.salidas.items():
            self.assertEqual(status, 200, combo)
            self.assertEqual([o["q"] for o in payload["opciones"]], [1, 2, 3, 4], combo)
            self.assertEqual([o["descarte"] for o in payload["opciones"]], [None, "sin_simbolo", "sin_simbolo", None],
                             combo)
            self.assertEqual(payload["entregables"], 2, combo)
            self.assertEqual(payload["tope_nodos"], self.COMBOS[combo], combo)

    def test_svg_editable_gets_the_tope_of_the_logo(self):
        for combo, tope in self.COMBOS.items():
            usados = self.topes_usados[combo]
            # 2 entregables x (grande + chica de 16 + chica de 32), todas con fill y el tope del logo
            self.assertEqual(usados, [{"fill": "#000000", "tope_nodos": tope}] * 6, combo)

    def test_every_delivered_svg_passes_with_its_tope(self):
        for combo, (_, payload) in self.salidas.items():
            tope = self.COMBOS[combo]
            for o in payload["opciones"]:
                if o["descarte"] is not None:
                    self.assertEqual((o["svg"], o["chica"], o["nodos"]), (None, None, None), combo)
                    continue
                self.assertEqual(editable.svg_editable(o["svg"], fill="#000000", tope_nodos=tope), [], combo)
                self.assertIn(f'data-ah-textura="{combo[1]}"', o["svg"])
                self.assertIn('data-ah-tamano="grande"', o["svg"])
                self.assertEqual(sorted(o["chica"]), ["16", "32"])
                for lado, chica in o["chica"].items():
                    self.assertEqual(editable.svg_editable(chica["svg"], fill="#000000", tope_nodos=tope), [])
                    self.assertIn('data-ah-tamano="chico"', chica["svg"])
                    self.assertTrue(chica["llega"], (combo, lado))

    def test_clean_simplifies_the_385_down_to_the_tope(self):
        q1 = self.salidas["simple", "clean"][1]["opciones"][0]
        self.assertEqual(q1["nodos_vtracer"], NODOS_385)
        self.assertGreaterEqual(q1["simplificacion"]["nivel"], 1)
        self.assertLessEqual(q1["nodos"], 330)
        self.assertEqual(q1["nodos"], q1["simplificacion"]["nodos"])

    def test_rough_and_detailed_deliver_the_385_untouched(self):
        for combo in (("simple", "rough"), ("detailed", "clean")):
            q1 = self.salidas[combo][1]["opciones"][0]
            self.assertEqual((q1["nodos_vtracer"], q1["nodos"]), (NODOS_385, NODOS_385), combo)
            # con el tope de clean ese mismo SVG no pasa: el tope del logo es el que lo deja entregar
            self.assertEqual(editable.svg_editable(q1["svg"], fill="#000000", tope_nodos=330), ["nodos"], combo)
        self.assertEqual(self.salidas["simple", "rough"][1]["opciones"][0]["simplificacion"]["intentos"], 0)
        self.assertIsNone(self.salidas["detailed", "clean"][1]["opciones"][0]["simplificacion"])

    def test_a_violation_is_raised_not_hidden(self):
        with mock.patch.object(servicio, "tope_nodos", return_value=330):
            with self.assertRaisesRegex(servicio.SvgNoEditable, r"q1 grande no pasa svg_editable \(tope 330\)"):
                servicio.atender_procesar(cuerpo({"imagen": b64(GRILLA), "detail": "simple", "texture": "rough"}))

    def test_a_jpeg_grid_like_the_one_of_workers_ai(self):
        jpeg = codificar(grilla({2: cuadrado(), 3: anillo()}), "JPEG")
        status, payload = servicio.atender_procesar(cuerpo({"imagen": b64(jpeg), "detail": "simple", "texture": "clean"}))
        self.assertEqual(status, 200)
        self.assertEqual([o["descarte"] is None for o in payload["opciones"]], [False, True, True, False])


if __name__ == "__main__":
    unittest.main()
