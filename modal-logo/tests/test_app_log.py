"""El log de modal-logo/app.py no escribe datos del usuario: ni el prompt (trae el `subject` y la marca), ni la imagen,
ni el cuerpo del pedido. Hallazgo de la verificacion del paso 7 de W6: el docstring de app.py lo promete y no habia test.

Corre de verdad el codigo de las 4 llamadas a `_log` (procesar, FluxSchnell.cargar, generar 400 y generar 200) con
centinelas en el pedido, captura stdout y stderr (Modal guarda los dos) y exige que no aparezcan. Sin GPU, sin red y sin
instalar nada: app.py se carga con dobles minimos de la infraestructura (modal, fastapi, torch, diffusers) solo mientras
se importa y se llama; pedidos.py, servicio.py, vtracer y resvg son los reales. Cada caso controla tambien que su linea
de log salio, con su status y su error, y que el centinela llego al codigo: sin eso pasaria en vacio.

    python -B -m unittest discover -s modal-logo/tests
"""

import asyncio
import base64
import contextlib
import importlib.util
import io
import json
import sys
import types
import unittest
from pathlib import Path
from unittest import mock

from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
# Importados aca, fuera de mock.patch.dict: si se importaran por primera vez adentro, el patch los sacaria de sys.modules
# al salir y los otros tests verian modulos duplicados.
from afterhours_logo import pedidos, servicio  # noqa: E402,F401

APP = Path(__file__).resolve().parents[1] / "app.py"

MARCA = "MarcaCentinelaQZX"
CENTINELA_PROMPT = "PromptCentinelaWJK"
PROMPT = f"{MARCA} minimalist flat vector logo mark, {CENTINELA_PROMPT}, black on white, centered"
PNG_B64 = "iVBORw0KGgo"   # el comienzo del base64 de cualquier PNG


# --- dobles de la infraestructura ------------------------------------------------------------------------------------

def _identidad(funcion):
    return funcion


class _ImagenModal:
    """modal.Image: cada metodo encadenado (uv_pip_install, env, add_local_dir) devuelve la misma imagen."""

    def __getattr__(self, nombre):
        return lambda *args, **kwargs: self

    def imports(self):
        return contextlib.nullcontext()


class _AppModal:
    def __init__(self, nombre):
        self.nombre = nombre

    def function(self, **kwargs):
        return _identidad

    def cls(self, **kwargs):
        return _identidad


class _JSONResponse:
    def __init__(self, content, status_code=200):
        self.content = content
        self.status_code = status_code


def imagen_del_pipe():
    """Lo que devuelve el FLUX falso: un PNG real de 8x8."""
    return Image.new("RGB", (8, 8), (200, 30, 60))


class _PipeFalso:
    def __init__(self):
        self.prompts = []
        self.tokenizer = self.tokenizer_2 = lambda texto, **kwargs: types.SimpleNamespace(input_ids=texto.split())

    def to(self, dispositivo):
        return self

    def __call__(self, prompt, **kwargs):
        self.prompts.append(prompt)
        return types.SimpleNamespace(images=[imagen_del_pipe()])


class _Generador:
    def __init__(self, dispositivo):
        self.dispositivo = dispositivo

    def manual_seed(self, seed):
        return self


def _modulos_falsos():
    modal = types.ModuleType("modal")
    modal.Image = types.SimpleNamespace(debian_slim=lambda **kwargs: _ImagenModal())
    modal.App = _AppModal
    modal.Volume = types.SimpleNamespace(from_name=lambda nombre: object())
    modal.fastapi_endpoint = lambda **kwargs: _identidad
    modal.enter = lambda **kwargs: _identidad

    fastapi = types.ModuleType("fastapi")
    respuestas = types.ModuleType("fastapi.responses")
    respuestas.JSONResponse = _JSONResponse
    fastapi.Request = object
    fastapi.responses = respuestas

    torch = types.ModuleType("torch")
    torch.bfloat16 = "bfloat16"
    torch.Generator = _Generador
    torch.cuda = types.SimpleNamespace(get_device_name=lambda indice: "GPU de prueba")

    diffusers = types.ModuleType("diffusers")
    diffusers.FluxPipeline = types.SimpleNamespace(from_pretrained=lambda *args, **kwargs: _PipeFalso())

    return {"modal": modal, "fastapi": fastapi, "fastapi.responses": respuestas, "torch": torch, "diffusers": diffusers}


FALSOS = _modulos_falsos()


def cargar_app():
    spec = importlib.util.spec_from_file_location("app_modal_logo_bajo_test", APP)
    modulo = importlib.util.module_from_spec(spec)
    with mock.patch.dict(sys.modules, FALSOS):
        spec.loader.exec_module(modulo)
    return modulo


class Pedido:
    """El Request de fastapi: solo body()."""

    def __init__(self, cuerpo):
        self.cuerpo = cuerpo

    async def body(self):
        return self.cuerpo


def correr(funcion, *args, versiones_falsas=False):
    """(lo que devuelve, stdout, stderr). versiones_falsas: importlib.metadata.version de torch, diffusers y
    transformers, que no estan en el venv (solo generar las pide)."""
    out, err = io.StringIO(), io.StringIO()
    parche = mock.patch("importlib.metadata.version", return_value="0-test") if versiones_falsas \
        else contextlib.nullcontext()
    with mock.patch.dict(sys.modules, FALSOS), parche, contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        resultado = funcion(*args)
        if asyncio.iscoroutine(resultado):
            resultado = asyncio.run(resultado)
    return resultado, out.getvalue(), err.getvalue()


def lineas_de_log(stdout):
    """Las lineas JSON con "evento" (las de _log). Otra cosa impresa no se parsea: la atrapa la busqueda de centinelas."""
    salida = []
    for linea in stdout.splitlines():
        try:
            obj = json.loads(linea)
        except json.JSONDecodeError:
            continue
        if isinstance(obj, dict) and "evento" in obj:
            salida.append(obj)
    return salida


def resumen(lineas):
    return [(l["evento"], l.get("status"), l.get("error")) for l in lineas]


def b64_png(imagen):
    buffer = io.BytesIO()
    imagen.save(buffer, format="PNG")
    return base64.b64encode(buffer.getvalue()).decode("ascii")


def grilla_b64():
    """Grilla 2x2 de 1024 px en PNG con un circulo negro por cuadrante (lo que procesa /procesar de verdad)."""
    imagen = Image.new("RGB", (1024, 1024), "white")
    dibujo = ImageDraw.Draw(imagen)
    for ox in (0, 512):
        for oy in (0, 512):
            dibujo.ellipse((ox + 136, oy + 136, ox + 376, oy + 376), fill="black")
    return b64_png(imagen)


def cuerpo_json(obj):
    return json.dumps(obj).encode("utf-8")


class LogSinDatosDelUsuario(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = cargar_app()
        cls.grilla = grilla_b64()

    def assertSinRastros(self, stdout, stderr, prohibidos):
        texto = (stdout + "\n" + stderr).lower()
        for rastro in prohibidos:
            self.assertGreaterEqual(len(rastro), len(PNG_B64), f"rastro demasiado corto para buscarlo: {rastro!r}")
            if rastro.lower() in texto:   # sin assertNotIn: pegaria en el mensaje toda la salida (un cuerpo de MB)
                self.fail(f"el log escribio {rastro[:60]!r} (stdout + stderr: {len(texto)} caracteres)")

    def rastros_del_cuerpo(self, cuerpo):
        """Los centinelas que estan en el cuerpo, mas el cuerpo entero. El caso tiene que traer al menos uno."""
        texto = cuerpo.decode("utf-8")
        centinelas = [c for c in (MARCA, CENTINELA_PROMPT) if c in texto]
        self.assertTrue(centinelas, "el caso no lleva ningun centinela: no probaria nada")
        return centinelas + [texto]

    def flux_cargado(self):
        flux = self.app.FluxSchnell()
        _, out, err = correr(flux.cargar)
        return flux, out, err

    def test_cargar_logs_its_line_without_user_data(self):
        flux, out, err = self.flux_cargado()
        self.assertEqual(resumen(lineas_de_log(out)), [("cargar", None, None)])
        self.assertIsInstance(flux.pipe, _PipeFalso)
        self.assertSinRastros(out, err, [MARCA, CENTINELA_PROMPT, PROMPT])

    def test_generar_200_logs_neither_the_prompt_nor_the_image(self):
        flux, _, _ = self.flux_cargado()
        respuesta, out, err = correr(flux.generar, Pedido(cuerpo_json({"prompt": PROMPT})), versiones_falsas=True)
        self.assertEqual(respuesta.status_code, 200)
        self.assertEqual(flux.pipe.prompts, [PROMPT])   # el centinela llego al modelo
        imagen = b64_png(imagen_del_pipe())
        self.assertEqual(respuesta.content["imagen"], imagen)   # y lo que se busca es la imagen que se devolvio
        self.assertTrue(imagen.startswith(PNG_B64))
        self.assertEqual(resumen(lineas_de_log(out)), [("generar", 200, None)])
        self.assertSinRastros(out, err, [MARCA, CENTINELA_PROMPT, PROMPT, imagen[:64], imagen[-64:], PNG_B64])

    def test_generar_400_logs_neither_the_prompt_nor_the_body(self):
        largo = PROMPT + " "
        largo += "x" * (pedidos.MAX_PROMPT + 1 - len(largo))
        self.assertEqual(len(largo), 2049)
        casos = [
            ("campo_extra:marca", cuerpo_json({"prompt": PROMPT, "marca": MARCA})),
            ("prompt_largo", cuerpo_json({"prompt": largo})),
            ("tipo:prompt", cuerpo_json({"prompt": [MARCA, CENTINELA_PROMPT]})),
            ("json", ('{"prompt": "' + PROMPT).encode("utf-8")),
        ]
        for error, cuerpo in casos:
            with self.subTest(error=error):
                flux, _, _ = self.flux_cargado()
                respuesta, out, err = correr(flux.generar, Pedido(cuerpo))
                self.assertEqual(respuesta.status_code, 400)
                self.assertEqual(respuesta.content["error"], error)
                self.assertEqual(flux.pipe.prompts, [])
                self.assertEqual(resumen(lineas_de_log(out)), [("generar", 400, error)])
                self.assertSinRastros(out, err, self.rastros_del_cuerpo(cuerpo))

    def test_procesar_200_does_not_log_the_body_or_the_grid(self):
        cuerpo = cuerpo_json({"imagen": self.grilla, "detail": "simple", "texture": "clean"})
        respuesta, out, err = correr(self.app.procesar, Pedido(cuerpo))
        self.assertEqual(respuesta.status_code, 200)
        self.assertTrue(self.grilla.startswith(PNG_B64))
        self.assertEqual(resumen(lineas_de_log(out)), [("procesar", 200, None)])
        self.assertSinRastros(out, err, [cuerpo.decode("utf-8"), self.grilla[:64], self.grilla[-64:], PNG_B64])

    def test_procesar_400_does_not_log_the_body(self):
        casos = [
            ("detail", {"imagen": self.grilla, "detail": MARCA, "texture": "clean"}),
            ("campo_extra:prompt", {"imagen": self.grilla, "detail": "simple", "texture": "clean", "prompt": PROMPT}),
            ("base64", {"imagen": MARCA + "!!", "detail": "simple", "texture": "clean"}),
        ]
        for error, obj in casos:
            with self.subTest(error=error):
                cuerpo = cuerpo_json(obj)
                respuesta, out, err = correr(self.app.procesar, Pedido(cuerpo))
                self.assertEqual(respuesta.status_code, 400)
                self.assertEqual(respuesta.content["error"], error)
                self.assertEqual(resumen(lineas_de_log(out)), [("procesar", 400, error)])
                prohibidos = self.rastros_del_cuerpo(cuerpo)
                if obj["imagen"] == self.grilla:
                    prohibidos += [self.grilla[:64], PNG_B64]
                self.assertSinRastros(out, err, prohibidos)


if __name__ == "__main__":
    unittest.main()
