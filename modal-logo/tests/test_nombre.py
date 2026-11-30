"""Tests de afterhours_logo/nombre.py (W6, paso 10: POST /nombre). Sin red: fuentes sinteticas (tests/fuente_sintetica.py)
y la Bodoni Moda Italic real de tests/fixtures/fuentes (la del par 2, OFL, sin modificar).

    python -B -m unittest discover -s modal-logo/tests
"""

import io
import json
import math
import shutil
import sys
import tempfile
import unicodedata
import unittest
from pathlib import Path
from unittest import mock

import numpy as np
import resvg_py
from fontTools.pens.areaPen import AreaPen
from fontTools.pens.boundsPen import BoundsPen
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont
from PIL import Image

MODAL_LOGO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(MODAL_LOGO))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import fuente_sintetica as FS  # noqa: E402
from afterhours_logo import editable as E  # noqa: E402
from afterhours_logo import fuentes as F  # noqa: E402
from afterhours_logo import nombre as N  # noqa: E402
from afterhours_logo.pedidos import ErrorPedido  # noqa: E402

FIXTURE_DIR = MODAL_LOGO / "tests" / "fixtures" / "fuentes"
SCHEMA = MODAL_LOGO.parent / "shared" / "ai" / "brandbook.schema.json"
MANIFIESTO = F.cargar_manifiesto()
BODONI_IT = MANIFIESTO["pares"]["2"]


def bodoni(peso=None, ejes=None):
    corte = MANIFIESTO["cortes"][BODONI_IT]
    if peso is not None or ejes is not None:
        corte = corte | {"peso": peso if peso is not None else corte["peso"], "ejes": ejes or {}}
    return F.abrir(BODONI_IT, corte, FIXTURE_DIR)


def cuerpo(**campos):
    return json.dumps(campos).encode("utf-8")


def render(svg):
    with Image.open(io.BytesIO(bytes(resvg_py.svg_to_bytes(svg_string=svg)))) as im:
        return np.array(im.convert("RGBA"))[..., 3] >= 128


def svg_de_paths(ds, caja, fill_rule, margen=10):
    """Los d en un SVG con viewBox en la caja (corridos para que el origen quede en 0 0)."""
    dx, dy = margen - caja[0], margen - caja[1]
    w, h = E.numero(caja[2] - caja[0] + 2 * margen), E.numero(caja[3] - caja[1] + 2 * margen)
    paths = "".join(f'<path d="{E.mover_d(d, dx, dy)}" fill="#000000" fill-rule="{fill_rule}"/>' for d in ds)
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" width="{w}" height="{h}">{paths}</svg>'


def escapar(texto):
    return texto.replace("&", "&amp;").replace('"', "&quot;").replace("<", "&lt;").replace(">", "&gt;")


def svg_ah_nombre(payload, margen=10):
    """El grupo ah-nombre de la seccion 10 del plan con los glifos del payload (para svg_editable)."""
    caja = payload["metricas"]["caja"]
    dx, dy = margen - caja[0], margen - caja[1]
    w, h = E.numero(caja[2] - caja[0] + 2 * margen), E.numero(caja[3] - caja[1] + 2 * margen)
    paths, n = [], 0
    for g in payload["glifos"]:
        if g["d"] is None:
            continue
        n += 1
        glifo = escapar(g["texto"])
        paths.append(f'<path id="ah-nombre-{n:02d}" data-ah-glifo="{glifo}" d="{E.mover_d(g["d"], dx, dy)}" '
                     f'fill="#1a2b3c" fill-rule="{payload["fill_rule"]}"/>')
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" width="{w}" height="{h}" '
            f'data-ah-version="1" data-ah-variante="nombre"><title>{escapar(payload["texto"])}</title>'
            f'<g id="ah-nombre" data-ah-tratamiento="{payload["tratamiento"]}">{"".join(paths)}</g></svg>')


class Sintetica(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.dir)

    def fuente(self, **kw):
        clave, corte = FS.instalar(FS.construir(**kw), self.dir, ruta=f"ofl/sintetica/S{len(list(self.dir.rglob('*')))}.ttf")
        return clave, corte, F.abrir(clave, corte, self.dir)


class Tratamientos(unittest.TestCase):
    def test_the_7_values_are_the_schema_enum(self):
        def buscar(nodo):
            if isinstance(nodo, dict):
                if "tratamiento_texto" in nodo and isinstance(nodo["tratamiento_texto"], dict):
                    return nodo["tratamiento_texto"]["enum"]
                hijos = nodo.values()
            elif isinstance(nodo, list):
                hijos = nodo
            else:
                return None
            for v in hijos:
                r = buscar(v)
                if r:
                    return r
            return None

        enum = buscar(json.loads(SCHEMA.read_text(encoding="utf-8")))
        self.assertEqual(list(E.TRATAMIENTOS), enum)
        self.assertEqual(len(enum), 7)

    def test_case_and_spacing_of_each(self):
        esperado = {"mayusculas-ajustado": ("mayusculas", -0.02), "mayusculas-normal": ("mayusculas", 0.0),
                    "mayusculas-amplio": ("mayusculas", 0.12), "minusculas-ajustado": ("minusculas", -0.02),
                    "minusculas-normal": ("minusculas", 0.0), "titulo-ajustado": ("titulo", -0.02),
                    "titulo-normal": ("titulo", 0.0)}
        self.assertEqual({t: N.partes_tratamiento(t) for t in E.TRATAMIENTOS}, esperado)
        self.assertEqual(N.ESPACIADO_EM, {"ajustado": -0.02, "normal": 0.0, "amplio": 0.12})   # V5-N
        with self.assertRaises(ValueError):
            N.partes_tratamiento("minusculas-amplio")

    def test_titulo_cases_of_santino(self):
        casos = {"mi tienda": "Mi Tienda", "BBVA café": "BBVA Café", "AFTERHOUR BAR": "Afterhour Bar",
                 "AFTERHOUR bar": "AFTERHOUR Bar", "mi  tienda": "Mi  Tienda", "(mi) bar": "(Mi) Bar",
                 "ÑANDÚ": "Ñandú", "23 bar": "23 Bar"}
        for entrada, salida in casos.items():
            with self.subTest(entrada=entrada):
                self.assertEqual(N.aplicar_caja(entrada, "titulo"), salida)

    def test_titulo_hyphens_nbsp_and_unicode_titlecase(self):
        # S6 (Santino, 29/11): el guion y el espacio duro tambien separan palabras; la primera letra en titlecase
        # Unicode; la ß no cuenta como minuscula para decidir "todo en mayusculas"; el apostrofo no separa.
        casos = {"JEAN-LUC": "Jean-Luc", "afterhour-bar": "Afterhour-Bar", "Jean-Luc": "Jean-Luc",
                 "AFTERHOUR-BAR": "Afterhour-Bar", "co-op bar": "Co-Op Bar", "-bar": "-Bar", "a--b": "A--B",
                 "mi tienda": "Mi Tienda", "MI TIENDA": "Mi Tienda",
                 "ßeta": "Sseta", "ﬁn": "Fin", "ǆep": "ǅep", "STRAßE": "Straße", "straße": "Straße",
                 "l'atelier": "L'atelier", "L'ATELIER": "L'atelier", "O'CONNOR": "O'connor", "O'Connor": "O'Connor"}
        for entrada, salida in casos.items():
            with self.subTest(entrada=entrada):
                self.assertEqual(N.aplicar_caja(entrada, "titulo"), salida)

    def test_upper_and_lower(self):
        self.assertEqual(N.aplicar_caja("Ñandú café", "mayusculas"), "ÑANDÚ CAFÉ")
        self.assertEqual(N.aplicar_caja("Ñandú CAFÉ", "minusculas"), "ñandú café")


class Texto(unittest.TestCase):
    def test_nfc_trim_and_length_40(self):
        nfd = unicodedata.normalize("NFD", "  Ñandú  ")
        self.assertNotEqual(nfd.strip(), "Ñandú")
        self.assertEqual(N.leer_texto(nfd), "Ñandú")
        self.assertEqual(N.leer_texto(" " + "a" * 40 + " "), "a" * 40)
        with self.assertRaises(ErrorPedido) as e:
            N.leer_texto("a" * 41)
        self.assertEqual(e.exception.codigo, "texto_largo")
        self.assertEqual(N.leer_texto(unicodedata.normalize("NFD", "é" * 40)), "é" * 40)   # 40 despues de NFC

    def test_empty_and_control(self):
        for valor, codigo in (("", "texto_vacio"), ("   ", "texto_vacio"), ("a\nb", "texto_control"),
                              ("\tab", "texto_control"), ("ab\n", "texto_control"), ("a\x00", "texto_control"),
                              # S4: los de formato invisible (categoria Cf) son de control tambien
                              ("​", "texto_control"), ("﻿", "texto_control"), ("­", "texto_control"),
                              ("‍", "texto_control"), ("A​V", "texto_control"),
                              ("  ​  ", "texto_control")):
            with self.subTest(valor=valor):
                with self.assertRaises(ErrorPedido) as e:
                    N.leer_texto(valor)
                self.assertEqual(e.exception.codigo, codigo)

    def test_visible_unicode_still_enters(self):
        self.assertEqual(N.leer_texto("Ñandú Café ß ǆ 中"), "Ñandú Café ß ǆ 中")

    def test_the_limit_of_40_is_checked_again_after_the_case(self):
        # S5: ß -> SS, ﬄ -> FFL, İ -> i + punto, y la primera ß de Titulo -> Ss: la caja puede alargar el texto
        casos = [("ß" * 20, "mayusculas-normal", 200, 40), ("ß" * 21, "mayusculas-normal", 400, 42),
                 ("İ" * 20, "minusculas-normal", 200, 40), ("İ" * 21, "minusculas-normal", 400, 42),
                 ("ﬄ" * 13, "mayusculas-normal", 200, 39), ("ﬄ" * 14, "mayusculas-normal", 400, 42),
                 ("ß" * 39, "titulo-normal", 200, 40), ("ß" * 40, "titulo-normal", 400, 41),
                 ("a" * 40, "mayusculas-normal", 200, 40)]
        for texto, tratamiento, esperado, largo in casos:
            with self.subTest(texto=texto[:3], n=len(texto), tratamiento=tratamiento):
                status, p = N.atender_nombre(cuerpo(par=2, texto=texto, tratamiento=tratamiento), directorio=FIXTURE_DIR)
                self.assertEqual(status, esperado, p if status != 200 else None)
                if esperado == 200:
                    self.assertEqual((len(p["texto"]), len(p["glifos"])), (largo, largo))
                else:
                    self.assertEqual(p, {"error": "texto_largo", "detalle": f"el texto mide {largo} caracteres despues "
                                                                              f"de aplicar la caja (maximo 40)"})


class Pedido(unittest.TestCase):
    def codigo(self, obj, maximo=None):
        status, payload = N.atender_nombre(obj if isinstance(obj, bytes) else json.dumps(obj).encode("utf-8"),
                                           directorio=FIXTURE_DIR)
        self.assertEqual(status, 400, payload)
        return payload["error"]

    def test_each_400(self):
        ok = {"par": 2, "texto": "Patio Musgo", "tratamiento": "titulo-normal"}
        casos = [
            ({k: v for k, v in ok.items() if k != "par"}, "falta:par"),
            (ok | {"extra": 1}, "campo_extra:extra"),
            (ok | {"par": "2"}, "tipo:par"), (ok | {"par": True}, "tipo:par"), (ok | {"par": 2.0}, "tipo:par"),
            (ok | {"texto": 3}, "tipo:texto"), (ok | {"tratamiento": None}, "tipo:tratamiento"),
            (ok | {"par": 0}, "par"), (ok | {"par": 63}, "par"), (ok | {"par": -2}, "par"),
            (ok | {"tratamiento": "minusculas-amplio"}, "tratamiento"), (ok | {"tratamiento": "Titulo-normal"}, "tratamiento"),
            (ok | {"texto": " "}, "texto_vacio"), (ok | {"texto": "x" * 41}, "texto_largo"),
            (ok | {"texto": "a\u0007b"}, "texto_control"), (ok | {"texto": "Patio 中"}, "glifo_faltante"),
            (b'{"par": 2,', "json"), (b"[1]", "no_objeto"),
            (json.dumps(ok | {"texto": "a"}).encode() + b" " * 4096, "cuerpo_grande"),
        ]
        for obj, esperado in casos:
            with self.subTest(esperado=esperado, obj=str(obj)[:60]):
                self.assertEqual(self.codigo(obj), esperado)

    def test_4096_bytes_still_enter(self):
        base = json.dumps({"par": 2, "texto": "AV", "tratamiento": "titulo-normal"}).encode()
        status, _ = N.atender_nombre(base + b" " * (N.MAX_CUERPO_NOMBRE - len(base)), directorio=FIXTURE_DIR)
        self.assertEqual(status, 200)

    def test_missing_font_is_not_a_400(self):
        vacia = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, vacia)
        with self.assertRaises(F.FuenteNoDisponible):
            N.atender_nombre(cuerpo(par=4, texto="AV", tratamiento="titulo-normal"), directorio=vacia)

    def test_payload_shape(self):
        status, p = N.atender_nombre(cuerpo(par=2, texto="Patio Musgo", tratamiento="mayusculas-amplio"),
                                     directorio=FIXTURE_DIR)
        self.assertEqual(status, 200)
        self.assertEqual(set(p), {"par", "fuente", "texto", "tratamiento", "espaciado_em", "unidades_em", "fill_rule",
                                  "glifos", "metricas", "ms", "versiones"})
        self.assertEqual((p["par"], p["texto"], p["tratamiento"], p["espaciado_em"], p["unidades_em"], p["fill_rule"]),
                         (2, "PATIO MUSGO", "mayusculas-amplio", 0.12, 1000, "nonzero"))
        self.assertEqual(p["fuente"] | {}, {"familia": "Bodoni Moda", "archivo": "BodoniModa-Italic[opsz,wght].ttf",
                                            "ruta": "ofl/bodonimoda/BodoniModa-Italic[opsz,wght].ttf",
                                            "licencia": "OFL-1.1", "sha256": MANIFIESTO["cortes"][BODONI_IT]["sha256"],
                                            "italica": True, "italic_angle": -13.0,
                                            "ejes": {"wght": 400.0, "opsz": 72.0}})
        self.assertEqual(set(p["metricas"]), {"alto_mayuscula", "altura_x", "ascendente", "descendente", "avance", "caja"})
        self.assertEqual(set(p["versiones"]), {"fonttools", "uharfbuzz"})
        self.assertEqual([g["texto"] for g in p["glifos"]], list("PATIO MUSGO"))
        self.assertIsNone(p["glifos"][5]["d"])
        self.assertTrue(all(g["d"] for i, g in enumerate(p["glifos"]) if i != 5))


class Kerning(Sintetica):
    def test_av_narrower_than_a_plus_v_exact_in_synthetic(self):
        _, _, f = self.fuente(kern=-100)
        xs, avance = N.posiciones(f, N.dar_forma(f, "AV", 0.0), 0.0)
        self.assertEqual((xs, avance), ([0.0, 500.0], 1100.0))
        sueltas = sum(N.posiciones(f, N.dar_forma(f, c, 0.0), 0.0)[1] for c in "AV")
        self.assertEqual(sueltas, 1200.0)

    def test_av_narrower_than_a_plus_v_in_bodoni_moda_italic(self):
        f = bodoni()
        av = N.contornos(f, "AV", 0.0)["metricas"]["avance"]
        sueltas = sum(N.contornos(f, c, 0.0)["metricas"]["avance"] for c in "AV")
        self.assertLess(av, sueltas - 50)


class Espaciado(Sintetica):
    def test_n_minus_1_times_tracking_and_glyph_i_moves_i_times(self):
        _, _, f = self.fuente(upem=2048)
        for texto in ("AV", "HxH A", "AVAVAV", "H"):
            g = N.dar_forma(f, texto, 0.0)
            xs0, av0 = N.posiciones(f, g, 0.0)
            for em in N.ESPACIADO_EM.values():
                with self.subTest(texto=texto, em=em):
                    gt = N.dar_forma(f, texto, em)
                    self.assertEqual(len(gt), len(g))
                    xs, av = N.posiciones(f, gt, em)
                    self.assertAlmostEqual(av - av0, (len(texto) - 1) * em * 1000, delta=1e-9)
                    for i, (a, b) in enumerate(zip(xs, xs0)):
                        self.assertAlmostEqual(a - b, i * em * 1000, delta=1e-9)

    def test_the_public_payload_carries_the_spacing(self):
        _, _, f = self.fuente()
        self.assertEqual(N.contornos(f, "HxH", 0.12)["metricas"]["avance"], 600 + 500 + 600 + 2 * 120)
        self.assertEqual([g["x"] for g in N.contornos(f, "HxH", -0.02)["glifos"]], [0, 580, 1060])

    def test_ligatures_only_without_spacing(self):
        _, _, f = self.fuente()
        self.assertEqual([g["texto"] for g in N.contornos(f, "fi", 0.0)["glifos"]], ["fi"])
        for em in (0.12, -0.02):
            with self.subTest(em=em):
                self.assertEqual([g["texto"] for g in N.contornos(f, "fi", em)["glifos"]], ["f", "i"])

    def test_clig_is_also_off_with_spacing(self):
        # P6: `clig` esta prendida por defecto en HarfBuzz: sin apagarla, la ligadura sobreviviria al espaciado
        _, _, f = self.fuente(ligaduras=("clig",))
        self.assertEqual([g["texto"] for g in N.contornos(f, "fi", 0.0)["glifos"]], ["fi"])
        for em in (0.12, -0.02):
            with self.subTest(em=em):
                self.assertEqual([g["texto"] for g in N.contornos(f, "fi", em)["glifos"]], ["f", "i"])

    def test_the_four_optional_ligatures_are_switched_off_explicitly_and_only_with_spacing(self):
        # P6: HarfBuzz trae `dlig` y `hlig` apagadas por defecto, asi que el comportamiento no distingue "apagada por
        # nosotros" de "apagada por defecto": se controla lo que se le pasa a hb.shape (espia, el real corre igual).
        _, _, f = self.fuente()
        apagadas = {"liga": False, "clig": False, "dlig": False, "hlig": False}
        for em, esperado in ((0.0, {}), (0.12, apagadas), (-0.02, apagadas)):
            with self.subTest(em=em), mock.patch.object(N.hb, "shape", wraps=N.hb.shape) as espia:
                N.dar_forma(f, "fi", em)
                self.assertEqual(espia.call_count, 1)
                features = espia.call_args.args[2]
                self.assertIs(features["kern"], True)
                self.assertEqual({k: v for k, v in features.items() if k != "kern"}, esperado)


class EspaciadoPorCluster(unittest.TestCase):
    """S3: el espaciado se suma por cluster, no por glifo. Una marca combinante (mismo cluster que su base) no recibe
    espaciado propio. Con la Bodoni Moda Italic real del par 2 (el texto con marcas sin forma precompuesta)."""

    def pedir(self, texto, tratamiento):
        status, p = N.atender_nombre(cuerpo(par=2, texto=texto, tratamiento=tratamiento), directorio=FIXTURE_DIR)
        self.assertEqual(status, 200, p)
        return p

    def test_a_mark_stays_on_its_base_and_the_advance_counts_clusters(self):
        normal, amplio = self.pedir("H̃", "mayusculas-normal"), self.pedir("H̃", "mayusculas-amplio")
        for p in (normal, amplio):
            self.assertEqual([g["texto"] for g in p["glifos"]], ["H̃", "H̃"])   # dos glifos, un cluster
        self.assertAlmostEqual(amplio["glifos"][1]["x"] - amplio["glifos"][0]["x"],
                               normal["glifos"][1]["x"] - normal["glifos"][0]["x"], delta=0.02)
        self.assertAlmostEqual(amplio["glifos"][0]["x"], 0.0, delta=0.02)
        self.assertAlmostEqual(amplio["metricas"]["avance"], normal["metricas"]["avance"], delta=0.02)   # 1 cluster: 0 huecos

    def test_a_mark_in_the_middle_moves_with_its_base_and_the_next_letter_gets_one_gap(self):
        n, a = self.pedir("BİR", "minusculas-normal"), self.pedir("BİR", "minusculas-ajustado")
        self.assertEqual(n["texto"], "bi̇r")
        self.assertEqual([g["texto"] for g in n["glifos"]], ["b", "i̇", "i̇", "r"])
        desplazos = [round(ga["x"] - gn["x"], 2) for ga, gn in zip(a["glifos"], n["glifos"])]
        # ajustado = -0,02 em = -20: b no se corre, la i y su marca -20 (un hueco), la r -40 (dos huecos: 3 clusters)
        self.assertEqual(desplazos, [0.0, -20.0, -20.0, -40.0])
        self.assertAlmostEqual(a["metricas"]["avance"] - n["metricas"]["avance"], -40.0, delta=0.02)

    def test_two_clusters_one_with_a_mark_get_one_gap(self):
        n, a = self.pedir("H̃H", "mayusculas-normal"), self.pedir("H̃H", "mayusculas-amplio")
        self.assertEqual([round(ga["x"] - gn["x"], 2) for ga, gn in zip(a["glifos"], n["glifos"])], [0.0, 0.0, 120.0])
        self.assertAlmostEqual(a["metricas"]["avance"] - n["metricas"]["avance"], 120.0, delta=0.02)


class Geometria(Sintetica):
    def test_y_down_baseline_zero_and_exact_d(self):
        _, _, f = self.fuente(upem=2000)
        r = N.contornos(f, "AH", 0.0)
        self.assertEqual(r["glifos"][1]["d"], "M650 0 L650 -700 L1150 -700 L1150 0 Z")
        self.assertEqual(r["glifos"][0]["d"], "M50 0 L50 -700 L550 -700 L550 0 Z")

    def test_scale_from_2048_to_1000(self):
        _, _, f = self.fuente(upem=2048)
        m = N.contornos(f, "AV", 0.0)["metricas"]
        u = lambda v: round(v * 2.048) * 1000 / 2048  # noqa: E731
        self.assertAlmostEqual(m["alto_mayuscula"], u(700), places=2)
        self.assertAlmostEqual(m["altura_x"], u(500), places=2)
        self.assertAlmostEqual(m["avance"], 2 * u(600) + u(-100), places=2)
        self.assertAlmostEqual(m["ascendente"], u(800), places=2)
        self.assertAlmostEqual(m["descendente"], u(200), places=2)

    def test_metrics_and_box(self):
        _, _, f = self.fuente()
        m = N.contornos(f, "AV", 0.0)["metricas"]
        self.assertEqual(m, {"alto_mayuscula": 700, "altura_x": 500, "ascendente": 800, "descendente": 200,
                             "avance": 1100, "caja": [50, -700, 1050, 0]})

    def test_x_and_y_offsets_of_the_font_move_the_glyph_its_outline_and_the_box(self):
        # P6: H con un pos de (+30, +40) de GPOS (sube 40: en la salida, y hacia abajo, queda en -40)
        _, _, f = self.fuente(offsets={"H": (30, 40)})
        r = N.contornos(f, "AH", 0.0)
        self.assertEqual([g["x"] for g in r["glifos"]], [0, 630])
        self.assertEqual(r["glifos"][0]["d"], "M50 0 L50 -700 L550 -700 L550 0 Z")
        self.assertEqual(r["glifos"][1]["d"], "M680 -40 L680 -740 L1180 -740 L1180 -40 Z")
        self.assertEqual(r["metricas"]["caja"], [50, -740, 1180, 0])
        self.assertEqual(r["metricas"]["avance"], 1200)   # el offset no mueve la pluma
        # con espaciado se suma el hueco, no se pierde el offset
        self.assertEqual([g["x"] for g in N.contornos(f, "AH", 0.12)["glifos"]], [0, 750])

    def test_box_is_the_union_when_a_later_glyph_goes_further_left(self):
        _, _, f = self.fuente(kern=-700)   # V empieza en x = -100: su tinta (-50 a 450) sale a la izquierda de la A
        r = N.contornos(f, "AV", 0.0)
        self.assertEqual([g["x"] for g in r["glifos"]], [0, -100])
        self.assertEqual(r["metricas"]["caja"], [-50, -700, 550, 0])

    def test_cap_and_x_height_are_measured_and_os2_is_only_the_fallback(self):
        _, _, f = self.fuente(cap_os2=720, x_os2=480)
        m = N.contornos(f, "AV", 0.0)["metricas"]
        self.assertEqual((m["alto_mayuscula"], m["altura_x"]), (700, 500))   # medidos en H y x
        _, _, f = self.fuente(cap_os2=720, x_os2=480, sin_cmap="Hx")
        m = N.contornos(f, "AV", 0.0)["metricas"]
        self.assertEqual((m["alto_mayuscula"], m["altura_x"]), (720, 480))   # sin H ni x: OS/2
        _, _, f = self.fuente(cap_os2=0, x_os2=0, sin_cmap="Hx")
        m = N.contornos(f, "AV", 0.0)["metricas"]
        self.assertEqual((m["alto_mayuscula"], m["altura_x"]), (None, None))

    def test_space_has_no_d_and_counts(self):
        _, _, f = self.fuente()
        g = N.contornos(f, "A A", 0.0)["glifos"]
        self.assertEqual([(x["texto"], x["x"], x["d"] is None) for x in g], [("A", 0, False), (" ", 600, True),
                                                                             ("A", 850, False)])

    def test_nonzero_keeps_the_overlap_filled(self):
        _, _, f = self.fuente()
        r = N.contornos(f, "O", 0.0)
        caja = r["metricas"]["caja"]
        lleno = render(svg_de_paths([r["glifos"][0]["d"]], caja, N.FILL_RULE))
        hueco = render(svg_de_paths([r["glifos"][0]["d"]], caja, "evenodd"))
        self.assertEqual(caja, [50, -700, 600, 0])
        fila, columna = int(-350 - caja[1] + 10), int(325 - caja[0] + 10)   # (325, -350): medio de la superposicion (250-400)
        self.assertTrue(lleno[fila, columna])
        self.assertFalse(hueco[fila, columna])
        self.assertTrue(hueco[fila, int(150 - caja[0] + 10)])            # fuera de la superposicion, lleno en los dos
        self.assertEqual(N.FILL_RULE, "nonzero")

    def test_missing_glyph_after_the_case(self):
        clave, corte = FS.instalar(FS.construir(), self.dir, ruta="ofl/sintetica/G.ttf")
        m = FS.manifiesto_de(clave, corte, par=1)
        ok = N.atender_nombre(cuerpo(par=1, texto="x", tratamiento="minusculas-normal"), m, self.dir)
        self.assertEqual(ok[0], 200)
        mal = N.atender_nombre(cuerpo(par=1, texto="x", tratamiento="mayusculas-normal"), m, self.dir)
        self.assertEqual(mal, (400, {"error": "glifo_faltante",
                                     "detalle": "la fuente Sintetica no tiene 1 de los caracteres del texto",
                                     "faltan": ["X"]}))

    def test_missing_glyphs_go_in_their_own_field_and_never_in_the_detail(self):
        # S1: el detalle es generico; los caracteres del usuario salen solo en `faltan`.
        status, p = N.atender_nombre(cuerpo(par=2, texto="Patio 中秘中", tratamiento="titulo-normal"),
                                     directorio=FIXTURE_DIR)
        self.assertEqual(status, 400)
        self.assertEqual(p["error"], "glifo_faltante")
        self.assertEqual(p["faltan"], ["中", "秘"])
        self.assertEqual(p["detalle"], "la fuente Bodoni Moda no tiene 2 de los caracteres del texto")
        for c in "中秘":
            self.assertNotIn(c, p["detalle"])
        self.assertEqual(set(p), {"error", "detalle", "faltan"})

    def test_missing_cluster_goes_whole_into_faltan(self):
        # P3: `faltan` lleva el cluster entero (la letra que falta con sus marcas combinantes), no solo su primer
        # caracter; el limite de cada cluster sale de todos los clusters del texto, no solo de los que faltan.
        casos = [("Patio 中́", ["中́"], 1),                   # cluster al final del texto
                 ("Patio 中́a秘", ["中́", "秘"], 2),          # un cluster ok en el medio no entra en el primero
                 ("中́ab中́", ["中́"], 1),              # repetido: una sola vez
                 ("Pa秘́̂tio", ["秘́̂"], 1)]       # dos marcas sobre la misma base
        for texto, faltan, cuantos in casos:
            with self.subTest(texto=texto):
                status, p = N.atender_nombre(cuerpo(par=2, texto=texto, tratamiento="minusculas-normal"),
                                             directorio=FIXTURE_DIR)
                self.assertEqual(status, 400)
                self.assertEqual(p["error"], "glifo_faltante")
                self.assertEqual(p["faltan"], faltan)
                self.assertEqual(p["detalle"], f"la fuente Bodoni Moda no tiene {cuantos} de los caracteres del texto")


class Bodoni(unittest.TestCase):
    def test_pair_2_uses_the_italic_file_and_pair_4_the_upright(self):
        clave2, corte2 = F.corte_de_par(MANIFIESTO, 2)
        clave4, corte4 = F.corte_de_par(MANIFIESTO, 4)
        self.assertTrue(corte2["italica"])
        self.assertTrue(corte2["ruta"].endswith("BodoniModa-Italic[opsz,wght].ttf"))
        self.assertFalse(corte4["italica"])
        self.assertTrue(corte4["ruta"].endswith("BodoniModa[opsz,wght].ttf"))
        self.assertIsNone(F.corte_de_par(MANIFIESTO, 99))

    def test_italic_angle_is_applied_in_the_outline(self):
        f = bodoni()
        self.assertEqual(f.italic_angle, -13.0)
        d = N.contornos(f, "I", 0.0)["glifos"][0]["d"]
        caja = N.contornos(f, "I", 0.0)["metricas"]["caja"]
        mask = render(svg_de_paths([d], caja, "nonzero", margen=0))
        filas = np.where(mask.any(axis=1))[0]
        alto = filas[-1] - filas[0]
        y_abajo, y_arriba = filas[0] + int(alto * 0.8), filas[0] + int(alto * 0.2)   # dentro del fuste, sin serifas
        centro = lambda y: np.where(mask[y])[0].mean()  # noqa: E731
        angulo = math.degrees(math.atan((centro(y_arriba) - centro(y_abajo)) / (y_abajo - y_arriba)))
        self.assertAlmostEqual(angulo, -f.italic_angle, delta=3.0)

    def test_weight_changes_the_outline(self):
        d400 = N.contornos(bodoni(peso=400), "H", 0.0)["glifos"][0]["d"]
        d900 = N.contornos(bodoni(peso=900), "H", 0.0)["glifos"][0]["d"]
        caja = [-100, -800, 1000, 50]
        self.assertGreater(render(svg_de_paths([d900], caja, "nonzero")).sum(),
                           1.3 * render(svg_de_paths([d400], caja, "nonzero")).sum())

    def test_harfbuzz_axes_match_the_fonttools_instancer(self):
        path = FIXTURE_DIR / MANIFIESTO["cortes"][BODONI_IT]["ruta"]
        for peso in (400, 900):
            f = bodoni(peso=peso)
            self.assertEqual(f.ejes, {"wght": float(peso), "opsz": 72.0})
            inst = instantiateVariableFont(TTFont(path), dict(f.ejes))
            default = TTFont(path)
            for c in "Hao":
                with self.subTest(peso=peso, glifo=c):
                    gid = f.hb_font.get_nominal_glyph(ord(c))
                    nombre = inst.getBestCmap()[ord(c)]
                    hb_area, hb_box = AreaPen(), BoundsPen(None)
                    f.hb_font.draw_glyph_with_pen(gid, hb_area)
                    f.hb_font.draw_glyph_with_pen(gid, hb_box)
                    ft_area, ft_box = AreaPen(inst.getGlyphSet()), BoundsPen(inst.getGlyphSet())
                    inst.getGlyphSet()[nombre].draw(ft_area)
                    inst.getGlyphSet()[nombre].draw(ft_box)
                    self.assertAlmostEqual(hb_area.value, ft_area.value, delta=abs(ft_area.value) * 0.002)
                    for a, b in zip(hb_box.bounds, ft_box.bounds):
                        self.assertLessEqual(abs(a - b), 1.0)
                    def_area = AreaPen(default.getGlyphSet())
                    default.getGlyphSet()[nombre].draw(def_area)
                    self.assertGreater(abs(def_area.value - ft_area.value), abs(ft_area.value) * 0.01)

    def test_every_glyph_passes_svg_editable_in_ah_nombre(self):
        for tratamiento in E.TRATAMIENTOS:
            with self.subTest(tratamiento=tratamiento):
                status, p = N.atender_nombre(cuerpo(par=2, texto="Patio Musgo & Ñandú", tratamiento=tratamiento),
                                             directorio=FIXTURE_DIR)
                self.assertEqual(status, 200)
                self.assertEqual(E.svg_editable(svg_ah_nombre(p), fill="#1a2b3c"), [])
                for g in p["glifos"]:
                    if g["d"] is not None:
                        self.assertIsNotNone(E.nodos_d(g["d"]))


if __name__ == "__main__":
    unittest.main()
