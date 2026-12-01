"""Tests de afterhours_logo/fuentes.py, fuentes/bajar.py y fuentes/manifiesto.json (W6, paso 10). Sin red.

    python -B -m unittest discover -s modal-logo/tests
"""

import hashlib
import importlib.util
import io
import json
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
import urllib.error
from pathlib import Path

MODAL_LOGO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(MODAL_LOGO))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import fuente_sintetica as FS  # noqa: E402
from afterhours_logo import fuentes as F  # noqa: E402

WEB = MODAL_LOGO.parent
TYPE_PAIRS = WEB / "src" / "data" / "typePairs.ts"
FIXTURE_DIR = MODAL_LOGO / "tests" / "fixtures" / "fuentes"
COMMIT = "5026800714d07231937d92eb4cceabf06e05d74e"
FIXTURE_TEXTO_PAR = 33   # Karla (94 KB, OFL): el texto mas chico con kerning y wght; plan_W6.md seccion 13


def cargar_script(nombre):
    spec = importlib.util.spec_from_file_location(f"_script_{nombre}", MODAL_LOGO / "fuentes" / f"{nombre}.py")
    modulo = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(modulo)
    return modulo


def displays_de_typepairs():
    codigo = (f"import {{ TYPE_PAIRS }} from {json.dumps(TYPE_PAIRS.resolve().as_uri())};"
              "process.stdout.write(JSON.stringify(TYPE_PAIRS.map(p => ({ id: p.id, display: p.display }))))")
    salida = subprocess.run(["node", "--input-type=module", "-e", codigo], capture_output=True, text=True,
                            encoding="utf-8", check=True)
    return json.loads(salida.stdout)


def corte_variable(**extra):
    return {"familia": "X", "variable": True, "peso": 400, "ejes": {}} | extra


class EjesFinales(unittest.TestCase):
    def test_weight_and_named_axes_from_the_pair(self):
        fvar = {"wght": (100, 400, 900), "SOFT": (0, 0, 100), "WONK": (0, 0, 1), "opsz": (9, 144, 144)}
        self.assertEqual(F.ejes_finales(corte_variable(peso=900, ejes={"SOFT": 100}), fvar),
                         {"wght": 900.0, "SOFT": 100.0, "opsz": 72.0})

    def test_opsz_is_72_clamped_to_the_range_of_the_file(self):
        casos = [((6, 11, 96), 72.0), ((6, 12, 72), 72.0), ((8, 8, 48), 48.0), ((100, 100, 200), 100.0)]
        for rango, esperado in casos:
            with self.subTest(rango=rango):
                self.assertEqual(F.ejes_finales(corte_variable(), {"wght": (400, 400, 900), "opsz": rango}),
                                 {"wght": 400.0, "opsz": esperado})
        self.assertEqual(F.OPSZ, 72.0)

    def test_an_opsz_named_by_the_pair_wins(self):
        self.assertEqual(F.ejes_finales(corte_variable(ejes={"opsz": 20}), {"wght": (400, 400, 900), "opsz": (6, 11, 96)}),
                         {"wght": 400.0, "opsz": 20.0})

    def test_no_opsz_axis_no_opsz_and_other_axes_stay_at_default(self):
        self.assertEqual(F.ejes_finales(corte_variable(), {"wght": (400, 400, 900), "wdth": (75, 100, 125)}),
                         {"wght": 400.0})

    def test_errors_are_ours(self):
        with self.assertRaises(F.FuenteNoDisponible):
            F.ejes_finales(corte_variable(ejes={"SOFT": 100}), {"wght": (400, 400, 900)})       # eje que no esta
        with self.assertRaises(F.FuenteNoDisponible):
            F.ejes_finales(corte_variable(peso=950), {"wght": (400, 400, 900)})                 # fuera de rango
        with self.assertRaises(F.FuenteNoDisponible):
            F.ejes_finales(corte_variable(peso=600), {"opsz": (6, 11, 96)})                     # sin wght y peso != 400
        with self.assertRaises(F.FuenteNoDisponible):
            F.ejes_finales({"familia": "X", "variable": False, "peso": 400, "ejes": {}}, {"wght": (1, 2, 3)})
        self.assertEqual(F.ejes_finales({"familia": "X", "variable": False, "peso": 400, "ejes": {}}, {}), {})


class Abrir(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.dir)

    def test_synthetic_variable_font_gets_the_clamped_opsz(self):
        datos = FS.construir(ejes={"wght": (100, 400, 900), "opsz": (8, 12, 48)})
        clave, corte = FS.instalar(datos, self.dir, variable=True, peso=700)
        fuente = F.abrir(clave, corte, self.dir)
        self.assertEqual(fuente.ejes, {"wght": 700.0, "opsz": 48.0})
        self.assertEqual(fuente.upem, 1000)

    def test_missing_file_or_another_sha_is_our_error(self):
        clave, corte = FS.instalar(FS.construir(), self.dir)
        (self.dir / corte["ruta"]).unlink()
        with self.assertRaisesRegex(F.FuenteNoDisponible, "no esta el archivo"):
            F.abrir(clave, corte, self.dir)
        clave, corte = FS.instalar(FS.construir(kern=-90), self.dir, ruta="ofl/sintetica/Otra.ttf")
        corte = corte | {"sha256": hashlib.sha256(b"otra cosa").hexdigest()}
        with self.assertRaisesRegex(F.FuenteNoDisponible, "sha256"):
            F.abrir(clave, corte, self.dir)

    def test_dir_from_env(self):
        from unittest import mock
        with mock.patch.dict("os.environ", {"AH_FUENTES": str(self.dir)}):
            self.assertEqual(F.dir_fuentes(), self.dir)
        with mock.patch.dict("os.environ", {"AH_FUENTES": ""}):
            self.assertEqual(F.dir_fuentes(), MODAL_LOGO / ".fuentes")


class Manifiesto(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.m = json.loads((MODAL_LOGO / "fuentes" / "manifiesto.json").read_text(encoding="utf-8"))
        cls.displays = displays_de_typepairs()
        cls.armar = cargar_script("armar_manifiesto")

    def test_62_pairs_61_cuts_and_the_licenses(self):
        self.assertEqual(len(self.displays), 62)
        self.assertEqual(len(self.m["pares"]), 62)
        self.assertEqual(len(self.m["cortes"]), 61)
        self.assertEqual(sorted(int(k) for k in self.m["pares"]), sorted(p["id"] for p in self.displays))
        self.assertEqual(set(self.m["pares"].values()), set(self.m["cortes"]))
        licencias = {}
        for c in self.m["cortes"].values():
            licencias[c["licencia"]] = licencias.get(c["licencia"], 0) + 1
            self.assertEqual(c["licencia"], {"ofl": "OFL-1.1", "apache": "Apache-2.0"}[c["ruta"].split("/")[0]])
            self.assertRegex(c["sha256"], r"^[0-9a-f]{64}$")
            self.assertRegex(c["licencia_sha256"], r"^[0-9a-f]{64}$")
            self.assertTrue(c["ruta"].endswith(".ttf"))
            self.assertEqual(c["variable"], "[" in c["ruta"])
        self.assertEqual(licencias, {"OFL-1.1": 58, "Apache-2.0": 3})
        self.assertEqual((self.m["commit"], self.m["base_url"]), (COMMIT, "https://raw.githubusercontent.com/google/fonts"))

    def test_each_pair_maps_to_the_cut_of_its_headline_in_typepairs(self):
        for p in self.displays:
            d = p["display"]
            clave = self.m["pares"][str(p["id"])]
            corte = self.m["cortes"][clave]
            with self.subTest(par=p["id"]):
                self.assertEqual(clave, self.armar.corte_de(d)[0])
                self.assertEqual(corte["familia"], d["family"])
                self.assertEqual(corte["peso"], d.get("weight", 400))
                self.assertEqual(corte["italica"], (d.get("style") or {}).get("fontStyle") == "italic")
                self.assertEqual(corte["ejes"], self.armar.ejes_de_estilo(d.get("style")))
                self.assertEqual("Italic" in corte["ruta"], corte["italica"])

    def test_known_cuts(self):
        c = self.m["cortes"]
        self.assertEqual(c[self.m["pares"]["2"]]["ruta"], "ofl/bodonimoda/BodoniModa-Italic[opsz,wght].ttf")
        self.assertEqual(c[self.m["pares"]["4"]]["ruta"], "ofl/bodonimoda/BodoniModa[opsz,wght].ttf")
        self.assertEqual(c[self.m["pares"]["6"]] | {}, c["Fraunces|normal|900|SOFT=100"])
        self.assertEqual(c["Fraunces|normal|900|SOFT=100"]["ejes"], {"SOFT": 100.0})
        self.assertEqual(c[self.m["pares"]["7"]]["peso"], 600)
        self.assertEqual(c[self.m["pares"]["23"]]["peso"], 700)   # Nacho, 29/11: el peso del catalogo es el que carga la web
        self.assertEqual(c[self.m["pares"]["5"]]["licencia"], "Apache-2.0")

    def test_style_parsing_of_the_builder(self):
        self.assertEqual(self.armar.ejes_de_estilo({"fontVariationSettings": "'SOFT' 100, 'WONK' 1"}),
                         {"SOFT": 100.0, "WONK": 1.0})
        self.assertEqual(self.armar.ejes_de_estilo({"fontStyle": "italic"}), {})
        with self.assertRaises(ValueError):
            self.armar.ejes_de_estilo({"fontStretch": "125%"})
        with self.assertRaises(ValueError):
            self.armar.ejes_de_estilo({"fontVariationSettings": "SOFT 100"})

    def test_the_committed_fixture_is_the_manifest_file(self):
        corte = self.m["cortes"][self.m["pares"]["2"]]
        datos = (FIXTURE_DIR / corte["ruta"]).read_bytes()
        self.assertEqual(hashlib.sha256(datos).hexdigest(), corte["sha256"])
        lic = (FIXTURE_DIR / corte["licencia_ruta"]).read_bytes()
        self.assertEqual(hashlib.sha256(lic).hexdigest(), corte["licencia_sha256"])


def textos_de_typepairs():
    codigo = (f"import {{ TYPE_PAIRS }} from {json.dumps(TYPE_PAIRS.resolve().as_uri())};"
              "process.stdout.write(JSON.stringify(TYPE_PAIRS.map(p => ({ id: p.id, text: p.text }))))")
    salida = subprocess.run(["node", "--input-type=module", "-e", codigo], capture_output=True, text=True,
                            encoding="utf-8", check=True)
    return json.loads(salida.stdout)


class ManifiestoTexto(unittest.TestCase):
    """W6, paso 12c (plan_W6.md, seccion 13): los cortes de texto de los 62 pares, para /nombre con rol `texto`."""

    @classmethod
    def setUpClass(cls):
        cls.m = json.loads((MODAL_LOGO / "fuentes" / "manifiesto.json").read_text(encoding="utf-8"))
        cls.textos = textos_de_typepairs()
        cls.armar = cargar_script("armar_manifiesto")

    def test_62_pairs_39_text_cuts_and_the_files(self):
        self.assertEqual(len(self.textos), 62)
        self.assertEqual(len(self.m["textos"]), 62)
        self.assertEqual(len(self.m["cortes_texto"]), 39)
        self.assertEqual(sorted(int(k) for k in self.m["textos"]), sorted(p["id"] for p in self.textos))
        self.assertEqual(set(self.m["textos"].values()), set(self.m["cortes_texto"]))
        for clave, c in self.m["cortes_texto"].items():
            with self.subTest(corte=clave):
                self.assertIn(c["ruta"].split("/")[0], ("ofl", "apache"))
                self.assertEqual(c["licencia"], {"ofl": "OFL-1.1", "apache": "Apache-2.0"}[c["ruta"].split("/")[0]])
                self.assertRegex(c["sha256"], r"^[0-9a-f]{64}$")
                self.assertRegex(c["licencia_sha256"], r"^[0-9a-f]{64}$")
                self.assertTrue(c["ruta"].endswith(".ttf"))
                self.assertEqual(c["variable"], "[" in c["ruta"])

    def test_each_pair_maps_to_the_cut_of_its_text_in_typepairs(self):
        for p in self.textos:
            t = p["text"]
            clave = self.m["textos"][str(p["id"])]
            corte = self.m["cortes_texto"][clave]
            with self.subTest(par=p["id"]):
                self.assertEqual(clave, self.armar.corte_de_texto(t)[0])
                self.assertEqual(corte["familia"], t["family"])
                self.assertEqual(corte["peso"], t.get("weight", 400))
                self.assertFalse(corte["italica"])
                self.assertEqual(corte["ejes"], self.armar.ejes_de_estilo(t.get("style"), texto=True))

    def test_pair_8_is_archivo_at_wdth_125_and_only_it_has_axes(self):
        clave = self.m["textos"]["8"]
        self.assertEqual(clave, "Archivo|normal|400|wdth=125")
        self.assertEqual(self.m["cortes_texto"][clave]["ejes"], {"wdth": 125.0})
        self.assertEqual(sorted(k for k, c in self.m["cortes_texto"].items() if c["ejes"]), [clave])

    def test_the_headline_part_of_the_manifest_is_not_touched_and_the_rules_are_there(self):
        self.assertEqual((len(self.m["pares"]), len(self.m["cortes"])), (62, 61))
        # La lista de Nacho (30/11) la escribe armar_manifiesto.py y la lleva manifiesto.json: las dos tienen que coincidir.
        self.assertEqual(self.m["regla_titulo"], {"minusculas_en_medio": self.armar.MINUSCULAS_EN_MEDIO})
        self.assertEqual(len(self.armar.MINUSCULAS_EN_MEDIO), 17)
        self.assertIn("no se fuerza", self.m["regla_opsz_texto"])

    def test_fontstretch_becomes_the_wdth_axis_only_for_text(self):
        self.assertEqual(self.armar.ejes_de_estilo({"fontStretch": "125%"}, texto=True), {"wdth": 125.0})
        self.assertEqual(self.armar.ejes_de_estilo({"fontStretch": "87.5%"}, texto=True), {"wdth": 87.5})
        with self.assertRaises(ValueError):
            self.armar.ejes_de_estilo({"fontStretch": "wide"}, texto=True)
        with self.assertRaises(ValueError):
            self.armar.ejes_de_estilo({"fontStretch": "125%"})   # titular: sigue sin regla

    def test_the_committed_text_fixture_is_the_manifest_file(self):
        corte = self.m["cortes_texto"][self.m["textos"][str(FIXTURE_TEXTO_PAR)]]
        datos = (FIXTURE_DIR / corte["ruta"]).read_bytes()
        self.assertEqual(hashlib.sha256(datos).hexdigest(), corte["sha256"])
        lic = (FIXTURE_DIR / corte["licencia_ruta"]).read_bytes()
        self.assertEqual(hashlib.sha256(lic).hexdigest(), corte["licencia_sha256"])
        self.assertLess(len(datos), 250_000)


class _Respuesta(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *a):
        self.close()


class Bajar(unittest.TestCase):
    def setUp(self):
        self.bajar = cargar_script("bajar")
        self.dir = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.dir)
        self.datos = {"ofl/a/A.ttf": b"fuente A", "ofl/a/OFL.txt": b"licencia", "ofl/b/B.ttf": b"fuente B"}
        sha = lambda r: hashlib.sha256(self.datos[r]).hexdigest()  # noqa: E731
        corte = lambda r: {"ruta": r, "sha256": sha(r), "bytes": len(self.datos[r]), "licencia_ruta": "ofl/a/OFL.txt",  # noqa: E731
                           "licencia_sha256": sha("ofl/a/OFL.txt"), "licencia_bytes": 8}
        self.manifiesto = {"base_url": "https://ejemplo", "commit": "c0ffee",
                           "cortes": {"A": corte("ofl/a/A.ttf"), "B": corte("ofl/b/B.ttf")}}
        self.path = self.dir / "m.json"
        self.path.write_text(json.dumps(self.manifiesto), encoding="utf-8")
        self.pedidos = []

    def abrir(self, u, timeout):
        self.pedidos.append(u)
        return _Respuesta(self.datos[u.split("/c0ffee/", 1)[1]])

    def test_downloads_once_verifies_and_skips_what_is_there(self):
        destino = self.dir / "f"
        self.assertEqual(self.bajar.bajar(self.path, destino, self.abrir), {"bajados": 3, "presentes": 0})
        self.assertEqual(sorted(self.pedidos), sorted(f"https://ejemplo/c0ffee/{r}" for r in self.datos))
        for r, d in self.datos.items():
            self.assertEqual((destino / r).read_bytes(), d)
        self.assertEqual(self.bajar.bajar(self.path, destino, self.abrir), {"bajados": 0, "presentes": 3})
        self.assertEqual(len(self.pedidos), 3)

    def test_another_sha_downloaded_or_present_fails_and_leaves_no_file(self):
        destino = self.dir / "f"
        self.datos["ofl/b/B.ttf"] = b"fuente C"   # mismo largo, otro contenido
        with self.assertRaises(self.bajar.ShaDistinto):
            self.bajar.bajar(self.path, destino, self.abrir)
        self.assertFalse((destino / "ofl/b/B.ttf").exists())
        self.assertEqual([p.name for p in (destino / "ofl/b").iterdir()] if (destino / "ofl/b").exists() else [], [])
        self.datos["ofl/b/B.ttf"] = b"fuente B"
        (destino / "ofl/a").mkdir(parents=True, exist_ok=True)
        (destino / "ofl/a/A.ttf").write_bytes(b"fuente X")
        with self.assertRaises(self.bajar.ShaDistinto):
            self.bajar.bajar(self.path, destino, self.abrir)

    def test_network_errors_are_retried_up_to_3_and_then_raised(self):
        fallas = {"n": 0}

        def abrir_que_falla(u, timeout, veces):
            if fallas["n"] < veces:
                fallas["n"] += 1
                raise urllib.error.URLError("sin red")
            return self.abrir(u, timeout)

        self.bajar.bajar(self.path, self.dir / "f1", lambda u, timeout: abrir_que_falla(u, timeout, 2))
        self.assertEqual(fallas["n"], 2)
        fallas["n"] = 0
        with self.assertRaises(urllib.error.URLError):
            self.bajar.bajar(self.path, self.dir / "f2", lambda u, timeout: abrir_que_falla(u, timeout, 3))
        self.assertEqual(fallas["n"], 3)

    def test_paths_outside_the_destination_are_rejected_before_any_download_or_write(self):
        # S7: una ruta absoluta o con `..` (del manifiesto) escribiria fuera de la carpeta de destino
        for ruta in ("../escaped.ttf", "ofl/../../escaped.ttf", "/etc/escaped.ttf", "C:/escaped.ttf", "C:escaped.ttf",
                     "ofl\\..\\escaped.ttf", "\\escaped.ttf", ""):
            for campo in ("ruta", "licencia_ruta"):
                with self.subTest(ruta=ruta, campo=campo):
                    roto = json.loads(json.dumps(self.manifiesto))
                    roto["cortes"]["A"][campo] = ruta
                    with self.assertRaisesRegex(ValueError, "ruta"):
                        self.bajar.archivos(roto)
                    mal = self.dir / "mal.json"
                    mal.write_text(json.dumps(roto), encoding="utf-8")
                    destino = self.dir / "f"
                    with self.assertRaisesRegex(ValueError, "ruta"):
                        self.bajar.bajar(mal, destino, self.abrir)
                    self.assertEqual(self.pedidos, [])
                    self.assertFalse(destino.exists())
                    self.assertFalse((self.dir / "escaped.ttf").exists())

    def test_a_dot_dot_inside_a_name_is_not_a_parent_folder(self):
        ok = json.loads(json.dumps(self.manifiesto))
        ok["cortes"]["A"]["ruta"] = "ofl/a/A..b[opsz,wght].ttf"
        self.assertIn("ofl/a/A..b[opsz,wght].ttf", [r for r, _, _ in self.bajar.archivos(ok)])

    def test_the_text_cuts_are_downloaded_too_and_share_files_with_the_headlines(self):
        m = json.loads(json.dumps(self.manifiesto))
        m["cortes_texto"] = {"T": m["cortes"]["B"] | {},
                             "U": m["cortes"]["A"] | {"ruta": "ofl/c/C.ttf", "licencia_ruta": "ofl/c/OFL.txt"}}
        m["cortes_texto"]["U"]["licencia_sha256"] = m["cortes"]["A"]["licencia_sha256"]
        self.assertEqual([r for r, _, _ in self.bajar.archivos(m)],
                         ["ofl/a/A.ttf", "ofl/a/OFL.txt", "ofl/b/B.ttf", "ofl/c/C.ttf", "ofl/c/OFL.txt"])

    def test_list_of_files_dedups_the_shared_license(self):
        self.assertEqual([r for r, _, _ in self.bajar.archivos(self.manifiesto)],
                         ["ofl/a/A.ttf", "ofl/a/OFL.txt", "ofl/b/B.ttf"])
        roto = json.loads(json.dumps(self.manifiesto))
        roto["cortes"]["B"]["licencia_sha256"] = "0" * 64
        with self.assertRaises(ValueError):
            self.bajar.archivos(roto)


if __name__ == "__main__":
    unittest.main()
