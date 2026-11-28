"""Tests de modal-logo/app.py (paso 7 de W6) leyendo su codigo con ast: no hace falta fastapi ni red.

El 401 sin cabeceras de proxy auth lo devuelve el borde de Modal antes de llegar al codigo de la app, asi que local solo
se puede verificar que los dos endpoints lo piden (requires_proxy_auth=True). El 401 real se mide en el paso 7b con un
pedido sin cabeceras y otro con cabeceras falsas (afterhours-ai/scripts/w6_paso7b_serve.py, en el repo del laboratorio).

    python -B -m unittest discover -s modal-logo/tests
"""

import ast
import unittest
from pathlib import Path

APP = Path(__file__).resolve().parents[1] / "app.py"


def arbol():
    return ast.parse(APP.read_text(encoding="utf-8"))


def nombre(nodo):
    """'modal.fastapi_endpoint' de un ast.Attribute/Name (o de la llamada que lo envuelve)."""
    if isinstance(nodo, ast.Call):
        return nombre(nodo.func)
    if isinstance(nodo, ast.Attribute):
        return f"{nombre(nodo.value)}.{nodo.attr}"
    if isinstance(nodo, ast.Name):
        return nodo.id
    return None


def kwargs(llamada):
    return {k.arg: k.value for k in llamada.keywords}


def constantes(t):
    return {n.targets[0].id: n.value for n in t.body
            if isinstance(n, ast.Assign) and len(n.targets) == 1 and isinstance(n.targets[0], ast.Name)}


def endpoints(t):
    """{nombre calificado: kwargs del decorador fastapi_endpoint} de las funciones de primer nivel y de los metodos."""
    salida = {}

    def mirar(funcion, prefijo):
        for d in funcion.decorator_list:
            if nombre(d) == "modal.fastapi_endpoint":
                salida[prefijo + funcion.name] = {k: ast.literal_eval(v) for k, v in kwargs(d).items()}

    for n in t.body:
        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)):
            mirar(n, "")
        elif isinstance(n, ast.ClassDef):
            for m in n.body:
                if isinstance(m, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    mirar(m, n.name + ".")
    return salida


class Endpoints(unittest.TestCase):
    def test_exactly_three_post_endpoints_and_all_require_proxy_auth(self):
        self.assertEqual(endpoints(arbol()), {
            "procesar": {"method": "POST", "requires_proxy_auth": True},
            "nombre": {"method": "POST", "requires_proxy_auth": True},
            "FluxSchnell.generar": {"method": "POST", "requires_proxy_auth": True},
        })

    def test_no_other_web_decorator(self):
        usados = {nombre(d) for n in ast.walk(arbol()) if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))
                  for d in n.decorator_list}
        self.assertEqual(usados & {"modal.asgi_app", "modal.wsgi_app", "modal.web_server", "modal.web_endpoint"},
                         set())


class Gpu(unittest.TestCase):
    def test_a100_of_40_or_80_and_never_l4(self):
        t = arbol()
        self.assertEqual(ast.literal_eval(constantes(t)["GPUS"]), ["A100-40GB", "A100-80GB"])
        clase = next(n for n in t.body if isinstance(n, ast.ClassDef) and n.name == "FluxSchnell")
        dec = next(d for d in clase.decorator_list if nombre(d) == "app.cls")
        self.assertEqual(nombre(kwargs(dec)["gpu"]), "GPUS")
        textos = [n.value for n in ast.walk(t) if isinstance(n, ast.Constant) and isinstance(n.value, str)]
        self.assertFalse([s for s in textos if s.strip().upper().startswith("L4")])  # ni "L4" ni "l4:2"

    def test_the_model_of_l0(self):
        c = {k: ast.literal_eval(v) for k, v in constantes(arbol()).items() if k in (
            "MODEL_ID", "MODEL_REVISION", "VOLUME_NAME", "PYTHON_GPU", "MAX_SEQUENCE_LENGTH")}
        self.assertEqual(c, {"MODEL_ID": "black-forest-labs/FLUX.1-schnell",
                             "MODEL_REVISION": "741f7c3ce8b383c54771c7003378a50191e9efe9",
                             "VOLUME_NAME": "l0-flux-schnell", "PYTHON_GPU": "3.12", "MAX_SEQUENCE_LENGTH": 256})


class ImagenCpu(unittest.TestCase):
    def test_python_314_and_the_requirements_of_the_parity(self):
        t = arbol()
        c = constantes(t)
        self.assertEqual(ast.literal_eval(c["PYTHON_CPU"]), "3.14")
        funcion = next(n for n in t.body if isinstance(n, ast.FunctionDef) and n.name == "imagen_cpu")
        llamadas = [n for n in ast.walk(funcion) if isinstance(n, ast.Call)]
        debian = [kwargs(n) for n in llamadas if nombre(n) == "modal.Image.debian_slim"]
        self.assertEqual([nombre(k["python_version"]) for k in debian], ["PYTHON_CPU"])
        reqs = [ast.unparse(kwargs(n)["requirements"]) for n in llamadas
                if nombre(n).endswith("uv_pip_install") and "requirements" in kwargs(n)]
        self.assertEqual(reqs, ["[str(REQUIREMENTS)]"])
        self.assertEqual(ast.unparse(c["REQUIREMENTS"]), "AQUI / 'requirements.txt'")



class ImagenNombre(unittest.TestCase):
    """Paso 10: las tipografias se bajan y verifican al construir la imagen de /nombre, en una capa antes del codigo."""

    def test_fonts_layer_downloads_and_verifies_with_bajar(self):
        t = arbol()
        c = {k: ast.unparse(v) for k, v in constantes(t).items()}
        self.assertEqual(c["MANIFIESTO"], "AQUI / 'fuentes' / 'manifiesto.json'")
        self.assertEqual(c["BAJAR"], "AQUI / 'fuentes' / 'bajar.py'")
        self.assertEqual((c["REMOTO_FUENTES"], c["DIR_FUENTES"], c["REMOTO_PAQUETE"]),
                         ("'/root/fuentes'", "'/fuentes'", "'/root/afterhours_logo'"))
        funcion = next(n for n in t.body if isinstance(n, ast.FunctionDef) and n.name == "imagen_fuentes")
        llamadas = [n for n in ast.walk(funcion) if isinstance(n, ast.Call)]
        locales = [(ast.unparse(n.args[0]), ast.unparse(n.args[1]), ast.unparse(kwargs(n)["copy"]))
                   for n in llamadas if nombre(n).endswith("add_local_file")]
        self.assertEqual(sorted(locales), [("BAJAR", "f'{REMOTO_FUENTES}/bajar.py'", "True"),
                                           ("MANIFIESTO", "f'{REMOTO_FUENTES}/manifiesto.json'", "True")])
        comandos = [ast.unparse(n.args[0]) for n in llamadas if nombre(n).endswith("run_commands")]
        self.assertEqual(comandos, ["f'python {REMOTO_FUENTES}/bajar.py {REMOTO_FUENTES}/manifiesto.json {DIR_FUENTES}'"])
        envs = [ast.unparse(n.args[0]) for n in llamadas if nombre(n).endswith(".env")]
        self.assertEqual(envs, ["{'AH_FUENTES': DIR_FUENTES}"])
        self.assertIn("imagen_cpu", [nombre(n) for n in llamadas])
        self.assertEqual(c["imagen_nombre"], "imagen_fuentes().add_local_dir(PAQUETE, REMOTO_PAQUETE)")

    def test_nombre_runs_on_that_image(self):
        t = arbol()
        funcion = next(n for n in t.body if isinstance(n, ast.AsyncFunctionDef) and n.name == "nombre")
        dec = next(d for d in funcion.decorator_list if nombre(d) == "app.function")
        self.assertEqual(nombre(kwargs(dec)["image"]), "imagen_nombre")

    def test_requirements_nombre_pins_exactly_the_two_packages_installed_here(self):
        """Santino, 28/11: fontTools y uharfbuzz en un archivo aparte; requirements.txt (paridad de /procesar) no cambia."""
        import importlib.metadata
        pins = {}
        for linea in (APP.parent / "requirements-nombre.txt").read_text(encoding="utf-8").splitlines():
            if linea.strip() and not linea.startswith("#"):
                nombre_paquete, version = linea.strip().split("==")
                pins[nombre_paquete] = version
        self.assertEqual(pins, {"fonttools": "4.68.0", "uharfbuzz": "0.57.0"})
        for nombre_paquete, version in pins.items():
            self.assertEqual(importlib.metadata.version(nombre_paquete), version, nombre_paquete)
        base = (APP.parent / "requirements.txt").read_text(encoding="utf-8").lower()
        self.assertFalse([p for p in ("fonttools", "uharfbuzz", "brotli") if p in base])

    def test_the_fonts_image_installs_requirements_nombre(self):
        t = arbol()
        self.assertEqual(ast.unparse(constantes(t)["REQUIREMENTS_NOMBRE"]), "AQUI / 'requirements-nombre.txt'")
        funcion = next(n for n in t.body if isinstance(n, ast.FunctionDef) and n.name == "imagen_fuentes")
        reqs = [ast.unparse(kwargs(n)["requirements"]) for n in ast.walk(funcion)
                if isinstance(n, ast.Call) and nombre(n).endswith("uv_pip_install") and "requirements" in kwargs(n)]
        self.assertEqual(reqs, ["[str(REQUIREMENTS_NOMBRE)]"])


if __name__ == "__main__":
    unittest.main()
