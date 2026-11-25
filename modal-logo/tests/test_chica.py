"""Tests de afterhours_logo/chica.py (W6, paso 6) con simbolos sinteticos: vtracer, resvg y el normalizador del paso 5
corren de verdad. La paridad del port con L0 y los 133 de trazo.md estan en el repo del laboratorio
(afterhours-ai/tests/test_w6_chica.py).

    python -B -m unittest discover -s modal-logo/tests
"""

import hashlib
import io
import re
import sys
import unittest
from pathlib import Path

import numpy as np
import resvg_py
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from afterhours_logo import chica  # noqa: E402
from afterhours_logo import editable as E  # noqa: E402
from afterhours_logo import procesar  # noqa: E402


def rgba(svg):
    with Image.open(io.BytesIO(bytes(resvg_py.svg_to_bytes(svg_string=svg)))) as imagen:
        return np.array(imagen.convert("RGBA"))


def con_tamano(svg, w, h):
    return re.sub(r' width="[^"]*" height="[^"]*"', f' width="{w}" height="{h}"', svg, count=1)


def grande_de(tinta, caso="ancho"):
    recorte = np.where(tinta, 0, 255).astype(np.uint8)
    return E.normalizar(procesar.vectorizar(recorte), caso=caso, dhash="0123456789abcdef", textura="clean")


def anillo(alto=200, ancho=260):
    """Trazo fino: un anillo de 3 px y una barra de 3 px (a 16 y a 32 px queda por debajo de 1 px)."""
    ys, xs = np.mgrid[0:alto, 0:ancho]
    r = np.hypot(xs - 100, ys - 100)
    return ((r < 80) & (r > 77)) | ((xs > 200) & (xs < 203) & (ys > 30) & (ys < 170))


def bloque(lado=120):
    """Trazo grueso: un cuadrado lleno (ya llega a 1 px a 16 px sin engrosar)."""
    tinta = np.zeros((lado, lado), dtype=bool)
    tinta[15:105, 15:105] = True
    return tinta


class Port(unittest.TestCase):
    def test_ancho_contorno(self):
        self.assertAlmostEqual(chica.ancho_contorno(2, 160, 16), (160 / 16 - 2) / (1 - 1 / 16))
        self.assertAlmostEqual(chica.ancho_contorno(2, 160, 32), (160 / 32 - 2) / (1 - 1 / 32))
        self.assertEqual(chica.ancho_contorno(20, 160, 16), 0.0)
        self.assertAlmostEqual(chica.ancho_contorno(2, 160), chica.ancho_contorno(2, 160, 16))

    def test_engrosar(self):
        svg = '<svg width="2" height="2"><path d="M0 0 L1 1 Z"/><path d="M0 0 L1 0 Z"/></svg>'
        self.assertIs(chica.engrosar(svg, 0), svg)
        grueso = chica.engrosar(svg, 1.23456, "#112233")
        self.assertEqual(grueso.count('stroke="#112233" stroke-width="1.235" stroke-linejoin="round" '
                                      'stroke-linecap="round"'), 2)
        with self.assertRaises(ValueError):
            chica.engrosar("<svg/>", 1)


class Iteracion(unittest.TestCase):
    """La escalera de w con una medida inyectada: trazo_de(w) -> (trazo, extra). Registra cada w probado."""

    def correr(self, w0, trazo_por_w):
        probados = []

        def trazo_de(w):
            probados.append(w)
            return trazo_por_w(w), {"w": w}
        return chica.iterar(w0, trazo_de), probados

    def test_factores(self):
        self.assertEqual(chica.PASO_W, 1.2)
        self.assertEqual(chica.TOPE_W, 2.0)
        self.assertEqual([round(f, 6) for f in chica.factores()], [1.0, 1.2, 1.44, 1.728, 2.0])

    def test_llega_con_la_formula(self):
        r, probados = self.correr(4.0, lambda w: 1.0)
        self.assertEqual((r["pasos"], r["llega"], probados), (0, True, [4.0]))

    def test_llega_en_el_segundo_paso(self):
        """Llega recien con 1,44: se queda ahi y no sigue subiendo."""
        r, probados = self.correr(10.0, lambda w: w / 14.0)
        self.assertEqual(r["pasos"], 2)
        self.assertTrue(r["llega"])
        self.assertAlmostEqual(r["w"], 14.4)
        self.assertEqual([round(w, 6) for w in probados], [10.0, 12.0, 14.4])

    def test_sin_llegar_se_entrega_con_el_tope(self):
        r, probados = self.correr(10.0, lambda w: 0.5)
        self.assertFalse(r["llega"])
        self.assertEqual(r["pasos"], 4)
        self.assertEqual(r["w"], 20.0)
        self.assertEqual(r["extra"], {"w": 20.0})
        self.assertEqual([round(w, 6) for w in probados], [10.0, 12.0, 14.4, 17.28, 20.0])

    def test_llega_justo_con_el_tope(self):
        r, _ = self.correr(10.0, lambda w: w / 20.0)
        self.assertEqual((r["pasos"], r["llega"], r["w"]), (4, True, 20.0))

    def test_sin_contorno_no_itera(self):
        r, probados = self.correr(0.0, lambda w: 0.9)
        self.assertEqual((r["pasos"], r["llega"], probados), (0, False, [0.0]))


class Chica(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.fina = grande_de(anillo())
        cls.gruesa = grande_de(bloque(), caso="cuadrado")
        cls.sha_fina = hashlib.sha256(cls.fina.encode("utf-8")).hexdigest()
        cls.v = chica.versiones(cls.fina)
        cls.vg = chica.versiones(cls.gruesa)

    def test_solo_16_y_32(self):
        self.assertEqual(chica.LADOS_CHICA, (16, 32))
        self.assertEqual(sorted(self.v), ["16", "32", "grande"])
        for lado in (8, 24, 64, 512):
            with self.assertRaises(ValueError):
                chica.version_chica(self.fina, lado)

    def test_la_grande_no_se_toca(self):
        self.assertIs(self.v["grande"], self.fina)
        self.assertEqual(hashlib.sha256(self.v["grande"].encode("utf-8")).hexdigest(), self.sha_fina)
        self.assertNotIn("stroke", self.v["grande"])

    def test_chica_editable_y_chico(self):
        for v in (self.v, self.vg):
            for lado in ("16", "32"):
                svg = v[lado]["svg"]
                self.assertEqual(E.svg_editable(svg, fill="#000000"), [], lado)
                self.assertIn('data-ah-tamano="chico"', svg)
                self.assertIn('data-ah-dhash="0123456789abcdef"', svg)
                self.assertIn('data-ah-textura="clean"', svg)
                self.assertRegex(svg, r'viewBox="0 0 ')

    def test_render_nativo_mide_el_lado(self):
        for v in (self.v, self.vg):
            for lado in (16, 32):
                alto, ancho = rgba(v[str(lado)]["svg"]).shape[:2]
                self.assertEqual(max(alto, ancho), lado)

    def test_w_sale_de_la_formula_y_de_la_escalera(self):
        m0 = procesar.medir_mascara(procesar.mascara(procesar.render(self.fina)))
        largo = max(m0["ancho"], m0["alto"])
        for lado in (16, 32):
            v = self.v[str(lado)]
            formula = chica.ancho_contorno(m0["trazo_px"], largo, lado)
            self.assertEqual(v["w_formula"], formula)
            esperado = float(E.numero(formula * [1, 1.2, 1.44, 1.728, 2][v["pasos"]]))
            self.assertEqual(v["w"], esperado)
            self.assertIn(f'stroke-width="{E.numero(esperado)}"', v["svg"])
        self.assertGreater(self.v["16"]["w_formula"], self.v["32"]["w_formula"])
        self.assertGreater(self.v["32"]["w"], 0)

    def test_agujeros_antes_y_despues(self):
        """El anillo tiene un agujero; la gruesa, ninguno. El engrosado no puede abrir agujeros nuevos en estos."""
        for lado in ("16", "32"):
            self.assertEqual(self.v[lado]["agujeros_antes"], 1)
            self.assertLessEqual(self.v[lado]["agujeros"], 1)
            self.assertEqual(self.vg[lado]["agujeros_antes"], 0)
            self.assertEqual(self.vg[lado]["agujeros"], 0)

    def test_caja_e_iou_contra_la_grande_engrosada(self):
        """La caja es la del engrosado (no la de la grande) y el render es el mismo a 512 px."""
        for lado in ("16", "32"):
            v = self.v[lado]
            engrosada = chica.engrosar(self.fina, v["w"])
            mask = procesar.mascara(procesar.render(engrosada))
            ys, xs = np.nonzero(mask)
            self.assertEqual(v["bbox"], [int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1])
            x0, y0, x1, y1 = v["bbox"]
            bw, bh = x1 - x0, y1 - y0
            k = 512 / max(bw, bh)
            w5, h5 = round(bw * k), round(bh * k)
            vista = re.sub(r'viewBox="0 0 [^"]*"', f'viewBox="{x0} {y0} {bw} {bh}"', engrosada, count=1)
            a = rgba(con_tamano(vista, w5, h5))[..., 3] >= 128
            b = rgba(con_tamano(v["svg"], w5, h5))[..., 3] >= 128
            self.assertGreaterEqual((a & b).sum() / (a | b).sum(), 0.999)

    def test_el_trazo_fino_llega_a_1_px(self):
        for lado in ("16", "32"):
            self.assertLess(self.v[lado]["trazo_antes"], 1)
            self.assertGreaterEqual(self.v[lado]["trazo"], 1)
            self.assertTrue(self.v[lado]["llega"])

    def test_trazo_grueso_sin_contorno(self):
        for lado in ("16", "32"):
            v = self.vg[lado]
            self.assertEqual(v["w"], 0.0)
            self.assertNotIn("stroke", v["svg"])
            self.assertTrue(v["llega"])
            self.assertEqual(v["bbox"], [15, 15, 105, 105])   # sin contorno, la caja es la del cuadrado

    def test_entrada_que_no_es_la_grande(self):
        with self.assertRaises(ValueError):
            chica.version_chica(self.v["16"]["svg"], 16)                       # ya es chica
        with self.assertRaises(ValueError):
            chica.version_chica(con_tamano(self.fina, 10, 10), 16)              # escalada
        self.assertGreaterEqual(self.fina.count("<path "), 2)   # anillo y barra: dos figuras
        dos_colores = self.fina.replace('fill="#000000"', 'fill="#111111"', 1)
        with self.assertRaises(ValueError):
            chica.version_chica(dos_colores, 16)
        with self.assertRaises(ValueError):
            chica.version_chica(self.fina.replace(' fill-rule="evenodd"', ""), 16)  # no pasa svg_editable


if __name__ == "__main__":
    unittest.main()
