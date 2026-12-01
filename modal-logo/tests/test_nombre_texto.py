"""Tests de /nombre con rol `texto`, la caja "como viene" y la regla de Titulo del manifiesto (W6, paso 12c;
plan_W6.md, seccion 13). Sin red: Karla (la del par 33, OFL) y Bodoni Moda Italic (par 2) estan en tests/fixtures/fuentes.

    python -B -m unittest discover -s modal-logo/tests
"""

import json
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

MODAL_LOGO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(MODAL_LOGO))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import fuente_sintetica as FS  # noqa: E402
from afterhours_logo import fuentes as F  # noqa: E402
from afterhours_logo import nombre as N  # noqa: E402

FIXTURE_DIR = MODAL_LOGO / "tests" / "fixtures" / "fuentes"
MANIFIESTO = F.cargar_manifiesto()
KARLA = MANIFIESTO["textos"]["33"]


def pedir(manifiesto=None, **campos):
    return N.atender_nombre(json.dumps(campos).encode("utf-8"), manifiesto, FIXTURE_DIR)


def sin_ms(p):
    return {k: v for k, v in p.items() if k != "ms"}


class RolTexto(unittest.TestCase):
    def test_the_text_cut_of_the_pair_is_used_and_the_answer_says_the_role(self):
        status, p = pedir(par=33, rol="texto", texto="Hecho a mano")
        self.assertEqual(status, 200, p)
        self.assertEqual((p["rol"], p["fuente"]["familia"], p["fuente"]["ruta"]),
                         ("texto", "Karla", MANIFIESTO["cortes_texto"][KARLA]["ruta"]))
        self.assertEqual(p["fuente"]["ejes"], {"wght": 400.0})   # sin opsz forzado, y Karla no lo tiene

    def test_without_treatment_the_case_is_as_it_comes_and_the_spacing_is_normal(self):
        texto = "Hecho a Mano & Ñandú"
        status, p = pedir(par=33, rol="texto", texto=texto)
        self.assertEqual(status, 200, p)
        self.assertEqual((p["texto"], p["tratamiento"], p["espaciado_em"]), (texto, None, 0.0))
        self.assertEqual("".join(g["texto"] for g in p["glifos"]), texto)

    def test_as_it_comes_is_the_same_as_a_lowercase_text_with_minusculas_normal(self):
        # "como viene" no cambia la caja y no espacia: con un texto ya en minusculas da lo mismo que minusculas-normal
        _, a = pedir(par=33, rol="texto", texto="hecho a mano")
        _, b = pedir(par=33, rol="texto", texto="hecho a mano", tratamiento="minusculas-normal")
        self.assertEqual((a["glifos"], a["metricas"]), (b["glifos"], b["metricas"]))
        self.assertEqual((a["tratamiento"], b["tratamiento"]), (None, "minusculas-normal"))

    def test_as_it_comes_does_not_uppercase_and_a_treatment_does(self):
        _, a = pedir(par=33, rol="texto", texto="hecho a mano")
        status, b = pedir(par=33, rol="texto", texto="hecho a mano", tratamiento="mayusculas-amplio")
        self.assertEqual(status, 200, b)
        self.assertEqual((a["texto"], b["texto"], b["espaciado_em"]), ("hecho a mano", "HECHO A MANO", 0.12))
        self.assertNotEqual(a["glifos"], b["glifos"])

    def test_the_headline_role_keeps_the_contract_of_today(self):
        ok = {"par": 2, "texto": "Patio Musgo", "tratamiento": "titulo-normal"}
        sin_rol = pedir(**ok)
        con_rol = pedir(**ok, rol="titular")
        self.assertEqual(sin_rol[0], 200)
        self.assertEqual(con_rol[1]["rol"], "titular")
        self.assertNotIn("rol", sin_rol[1])   # sin `rol` la respuesta es la de siempre
        self.assertEqual(sin_ms(sin_rol[1]), {k: v for k, v in sin_ms(con_rol[1]).items() if k != "rol"})
        self.assertEqual(sin_rol[1]["fuente"]["familia"], "Bodoni Moda")
        # el tratamiento sigue siendo obligatorio en la titular, con o sin rol
        self.assertEqual(pedir(par=2, texto="Patio")[1]["error"], "falta:tratamiento")
        self.assertEqual(pedir(par=2, texto="Patio", rol="titular")[1]["error"], "falta:tratamiento")

    def test_the_role_decides_which_cut_of_the_same_pair_is_used(self):
        m = MANIFIESTO | {"textos": MANIFIESTO["textos"] | {"2": KARLA}}   # el par 2: titular Bodoni, texto Karla
        _, titular = pedir(m, par=2, texto="Hecho", tratamiento="titulo-normal")
        _, texto = pedir(m, par=2, texto="Hecho", rol="texto")
        self.assertEqual((titular["fuente"]["familia"], texto["fuente"]["familia"]), ("Bodoni Moda", "Karla"))

    def test_the_400s_of_the_role(self):
        ok = {"par": 33, "texto": "Hecho", "rol": "texto"}
        casos = [(ok | {"rol": "display"}, "rol"), (ok | {"rol": "Texto"}, "rol"), (ok | {"rol": 3}, "tipo:rol"),
                 (ok | {"rol": None}, "tipo:rol"), (ok | {"tratamiento": "amplio"}, "tratamiento"),
                 (ok | {"par": 63}, "par"), (ok | {"texto": " "}, "texto_vacio"), (ok | {"texto": "Hecho 中"}, "glifo_faltante"),
                 (ok | {"extra": 1}, "campo_extra:extra")]
        for obj, codigo in casos:
            with self.subTest(codigo=codigo, obj=obj):
                status, p = pedir(**obj)
                self.assertEqual((status, p["error"]), (400, codigo), p)


class OpszDelTexto(unittest.TestCase):
    FVAR = {"wght": (400, 400, 900), "opsz": (6, 11, 96)}
    CORTE = {"familia": "X", "variable": True, "peso": 400, "ejes": {}}

    def test_the_headline_forces_opsz_72_and_the_text_does_not(self):
        self.assertEqual(F.ejes_finales(self.CORTE, self.FVAR), {"wght": 400.0, "opsz": 72.0})
        self.assertEqual(F.ejes_finales(self.CORTE, self.FVAR, rol="titular"), {"wght": 400.0, "opsz": 72.0})
        self.assertEqual(F.ejes_finales(self.CORTE, self.FVAR, rol="texto"), {"wght": 400.0})

    def test_an_axis_named_by_the_pair_still_goes_in_the_text(self):
        corte = self.CORTE | {"ejes": {"opsz": 20}}
        self.assertEqual(F.ejes_finales(corte, self.FVAR, rol="texto"), {"wght": 400.0, "opsz": 20.0})

    def test_the_text_cut_is_found_by_role(self):
        self.assertEqual(F.corte_de_par(MANIFIESTO, 33, "texto")[0], KARLA)
        self.assertEqual(F.corte_de_par(MANIFIESTO, 33)[0], MANIFIESTO["pares"]["33"])
        self.assertEqual(F.corte_de_par(MANIFIESTO, 33, "titular")[0], MANIFIESTO["pares"]["33"])
        self.assertIsNone(F.corte_de_par(MANIFIESTO, 99, "texto"))
        with self.assertRaises(ValueError):
            F.corte_de_par(MANIFIESTO, 33, "otro")

    def test_the_cache_does_not_mix_roles_of_the_same_cut(self):
        # un corte con el mismo nombre en la titular y en el texto (p. ej. "Outfit|normal|400") tiene ejes distintos:
        # con un archivo que SI tiene opsz, la titular lo fuerza y el texto no, y el cache no puede darle uno al otro
        directorio = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, directorio)
        clave, corte = FS.instalar(FS.construir(ejes={"wght": (100, 400, 900), "opsz": (8, 12, 48)}), directorio, variable=True)
        titular = F.abrir(clave, corte, directorio, "titular")
        texto = F.abrir(clave, corte, directorio, "texto")
        self.assertEqual(titular.ejes, {"wght": 400.0, "opsz": 48.0})
        self.assertEqual(texto.ejes, {"wght": 400.0})
        self.assertIs(F.abrir(clave, corte, directorio, "texto"), texto)
        self.assertIs(F.abrir(clave, corte, directorio, "titular"), titular)
        a = F.abrir(KARLA, MANIFIESTO["cortes_texto"][KARLA], FIXTURE_DIR, "texto")
        self.assertEqual(a.ejes, {"wght": 400.0})


class ReglaDeTitulo(unittest.TestCase):
    def con_regla(self, minusculas):
        return MANIFIESTO | {"regla_titulo": {"minusculas_en_medio": minusculas}}

    def titulo(self, texto, minusculas):
        status, p = pedir(self.con_regla(minusculas), par=2, texto=texto, tratamiento="titulo-normal")
        self.assertEqual(status, 200, p)
        return p["texto"]

    def test_the_manifest_ships_the_words_nacho_decided_on_30_11(self):
        # Decision 5 de Nacho (30/11): la lista exacta, escrita aca a mano (no leida del manifiesto).
        self.assertEqual(MANIFIESTO["regla_titulo"], {"minusculas_en_medio": [
            "y", "e", "o", "u", "de", "del", "la", "las", "el", "los", "en", "a", "al", "con", "por", "para", "sin"]})

    def test_without_a_list_the_rule_does_nothing_which_is_the_function_default(self):
        self.assertEqual(self.titulo("quique y gaspar", []), "Quique Y Gaspar")
        self.assertEqual(N.titulo("quique y gaspar"), "Quique Y Gaspar")

    def test_the_cases_of_nacho_with_the_manifest_as_it_ships(self):
        def con_el_manifiesto(texto):
            status, p = pedir(MANIFIESTO, par=2, texto=texto, tratamiento="titulo-normal")
            self.assertEqual(status, 200, p)
            return p["texto"]
        self.assertEqual(con_el_manifiesto("Quique y Gaspar"), "Quique y Gaspar")
        self.assertEqual(con_el_manifiesto("quique Y gaspar"), "Quique y Gaspar")
        self.assertEqual(con_el_manifiesto("Almacén de Ramos Generales La Esquina"), "Almacén de Ramos Generales la Esquina")
        self.assertEqual(con_el_manifiesto("El Faro"), "El Faro")          # la primera sigue en mayuscula
        self.assertEqual(con_el_manifiesto("el faro"), "El Faro")
        self.assertEqual(con_el_manifiesto("Pan Con Manteca"), "Pan con Manteca")

    def test_each_word_of_nachos_list_is_lowercase_in_the_middle_and_capital_as_the_first(self):
        palabras = ["y", "e", "o", "u", "de", "del", "la", "las", "el", "los", "en", "a", "al", "con", "por", "para", "sin"]
        for w in palabras:
            with self.subTest(palabra=w):
                self.assertEqual(self.titulo(f"casa {w.upper()} luna", palabras), f"Casa {w} Luna")
                self.assertEqual(self.titulo(f"{w} luna", palabras), f"{w.title()} Luna")

    def test_a_short_word_that_is_not_in_nachos_list_keeps_its_capital(self):
        for w in ("ni", "un", "su", "mi"):
            with self.subTest(palabra=w):
                self.assertEqual(self.titulo(f"casa {w} luna", ["y", "e", "o", "u", "de", "del", "la", "las", "el", "los",
                                                                "en", "a", "al", "con", "por", "para", "sin"]),
                                 f"Casa {w.title()} Luna")

    def test_a_word_of_the_list_stays_in_lowercase_in_the_middle(self):
        self.assertEqual(self.titulo("quique y gaspar", ["y"]), "Quique y Gaspar")
        self.assertEqual(self.titulo("casa de la luna", ["de", "la"]), "Casa de la Luna")
        self.assertEqual(self.titulo("QUIQUE Y GASPAR", ["y"]), "Quique y Gaspar")   # todo en mayusculas tambien
        self.assertEqual(self.titulo("quique Y gaspar", ["y"]), "Quique y Gaspar")

    def test_the_first_word_always_has_its_capital(self):
        self.assertEqual(self.titulo("y quique", ["y"]), "Y Quique")
        self.assertEqual(self.titulo("de la casa", ["de", "la"]), "De la Casa")

    def test_only_whole_words_count(self):
        self.assertEqual(self.titulo("yoga y yeso", ["y"]), "Yoga y Yeso")
        self.assertEqual(self.titulo("a-y-b", ["y"]), "A-y-B")   # el guion separa palabras

    def test_the_rule_does_not_touch_the_other_boxes(self):
        for tratamiento, esperado in (("mayusculas-normal", "QUIQUE Y GASPAR"), ("minusculas-normal", "quique y gaspar")):
            status, p = pedir(self.con_regla(["y"]), par=2, texto="Quique y Gaspar", tratamiento=tratamiento)
            self.assertEqual((status, p["texto"]), (200, esperado))

    def test_a_wrong_rule_in_the_manifest_is_our_error(self):
        for regla in ("y", [1], None, {"minusculas_en_medio": "y"}, {"minusculas_en_medio": [1]}):
            with self.subTest(regla=regla):
                with self.assertRaises(F.FuenteNoDisponible):
                    pedir(MANIFIESTO | {"regla_titulo": regla}, par=2, texto="Patio", tratamiento="titulo-normal")

    def test_the_text_role_with_a_title_treatment_uses_the_same_rule(self):
        status, p = pedir(self.con_regla(["y"]), par=33, rol="texto", texto="quique y gaspar", tratamiento="titulo-normal")
        self.assertEqual((status, p["texto"]), (200, "Quique y Gaspar"))


if __name__ == "__main__":
    unittest.main()
