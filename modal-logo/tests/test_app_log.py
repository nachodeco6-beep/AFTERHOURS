"""Tests de privacidad de logs de modal-logo/app.py: verifica que _log y la salida
por stdout/stderr nunca escriban el prompt, el nombre de marca, la imagen ni el
cuerpo del pedido en ninguna de las llamadas (cargar, generar 200, generar 400,
procesar y, desde el paso 10, nombre 200 y 400).

Carga modal-logo/app.py sin modificarlo, usando importlib y dobles de modal,
fastapi, torch y diffusers bajo mock.patch.dict(sys.modules). pedidos, servicio,
vtracer y resvg corren reales.

Test final de la prueba de codigo (27/11): base de Gemini (claves permitidas por
evento, detalle del error y "<svg" como centinelas) mas, de Claude Code: centinelas
buscados sin distinguir mayusculas, mensajes de falla que no pegan la salida
capturada, el pipe falso registra el prompt y se exige que lo recibio, y los
warnings aislados con warnings.catch_warnings (una DeprecationWarning de una
libreria no rompe la exigencia de stderr vacio; los print a stderr se siguen
capturando y el texto de los warnings tambien se revisa).

    python -B -m unittest modal-logo/tests/test_app_log.py
"""

import asyncio
import base64
import contextlib
import importlib.metadata
import importlib.util
import inspect
import io
import json
import sys
import types
import unittest
import warnings
from pathlib import Path
from unittest import mock

import numpy as np
from PIL import Image

MODAL_LOGO_DIR = Path(__file__).resolve().parents[1]
APP_PATH = MODAL_LOGO_DIR / "app.py"
if str(MODAL_LOGO_DIR) not in sys.path:
    sys.path.insert(0, str(MODAL_LOGO_DIR))

from afterhours_logo import pedidos, servicio  # noqa: E402

CENTINELA_MARCA = "MARCA_SECRETA_ZIRCONIO_9182"
CENTINELA_DETALLE = "orquidea_escarlata_privada_7364"
CENTINELA_PROMPT = (
    f"2x2 grid. Minimal vector symbol of {CENTINELA_DETALLE} for {CENTINELA_MARCA}. "
    "Solid black on pure white."
)
PREFIJO_PNG_B64 = "iVBORw0KGgo"

CLAVES_PERMITIDAS = {
    ("cargar", None): frozenset({"evento", "load_s"}),
    ("generar", 400): frozenset({"evento", "status", "error"}),
    ("generar", 200): frozenset({
        "evento",
        "status",
        "seed",
        "steps",
        "clip_tokens",
        "clip_truncado",
        "t5_tokens",
        "t5_truncado",
        "infer_s",
        "load_s",
        "llamada_en_contenedor",
        "container",
        "gpu_name",
    }),
    ("procesar", 200): frozenset({"evento", "status", "error", "entregables", "ms"}),
    ("procesar", 400): frozenset({"evento", "status", "error", "entregables", "ms"}),
    ("nombre", 200): frozenset({"evento", "status", "error", "par", "tratamiento", "glifos", "ms"}),
    ("nombre", 400): frozenset({"evento", "status", "error", "par", "tratamiento", "glifos", "ms"}),
}
FIXTURE_FUENTES = MODAL_LOGO_DIR / "tests" / "fixtures" / "fuentes"

_VERSION_REAL = importlib.metadata.version
_VERSIONES_DOBLES = {
    "torch": "2.15.0",
    "diffusers": "0.43.0",
    "transformers": "5.23.0",
}


def _crear_grilla_pil():
    """Grilla 1024x1024 blanca con un cuadrado negro centrado en el cuadrante 1."""
    rgb = np.full((1024, 1024, 3), 255, dtype=np.uint8)
    rgb[156:356, 156:356] = 0
    return Image.fromarray(rgb, "RGB")


def _pil_a_png_bytes(imagen):
    buf = io.BytesIO()
    imagen.save(buf, format="PNG")
    return buf.getvalue()


GRILLA_PIL = _crear_grilla_pil()
GRILLA_PNG = _pil_a_png_bytes(GRILLA_PIL)
GRILLA_B64 = base64.b64encode(GRILLA_PNG).decode("ascii")


class _RequestFalso:
    def __init__(self, cuerpo: bytes):
        self._cuerpo = cuerpo

    async def body(self) -> bytes:
        return self._cuerpo


class _JSONResponseFalso:
    def __init__(self, content, status_code=200):
        self.content = content
        self.status_code = status_code


class _ImagenModalFalsa:
    def uv_pip_install(self, *args, **kwargs):
        return self

    def env(self, *args, **kwargs):
        return self

    def add_local_dir(self, *args, **kwargs):
        return self

    def add_local_file(self, *args, **kwargs):
        return self

    def run_commands(self, *args, **kwargs):
        return self

    def imports(self):
        return contextlib.nullcontext()


class _AppModalFalsa:
    def __init__(self, name):
        self.name = name

    def function(self, *args, **kwargs):
        return lambda fn: fn

    def cls(self, *args, **kwargs):
        return lambda cls: cls


class _GeneratorFalso:
    def __init__(self, device):
        self.device = device
        self.seed = None

    def manual_seed(self, seed):
        self.seed = seed
        return self


class _PipeFalso:
    """FLUX falso: registra cada prompt que recibe, para exigir que el centinela llego al modelo."""

    def __init__(self, imagen_pil):
        self._imagen_pil = imagen_pil
        self.prompts = []

    def to(self, device):
        return self

    def tokenizer(self, texto, add_special_tokens=False):
        return types.SimpleNamespace(input_ids=texto.split())

    def tokenizer_2(self, texto):
        return types.SimpleNamespace(input_ids=texto.split())

    def __call__(self, prompt, **kwargs):
        self.prompts.append(prompt)
        return types.SimpleNamespace(images=[self._imagen_pil])


def _armar_dobles(imagen_pil):
    modal_mod = types.ModuleType("modal")
    modal_mod.Image = types.SimpleNamespace(debian_slim=lambda **kwargs: _ImagenModalFalsa())
    modal_mod.App = _AppModalFalsa
    modal_mod.Volume = types.SimpleNamespace(from_name=lambda name: types.SimpleNamespace(name=name))
    modal_mod.fastapi_endpoint = lambda *args, **kwargs: (lambda fn: fn)
    modal_mod.enter = lambda *args, **kwargs: (lambda fn: fn)

    fastapi_mod = types.ModuleType("fastapi")
    fastapi_mod.Request = _RequestFalso
    fastapi_responses = types.ModuleType("fastapi.responses")
    fastapi_responses.JSONResponse = _JSONResponseFalso
    fastapi_mod.responses = fastapi_responses

    torch_mod = types.ModuleType("torch")
    torch_mod.bfloat16 = "bfloat16"
    torch_mod.Generator = _GeneratorFalso
    torch_mod.cuda = types.SimpleNamespace(get_device_name=lambda idx=0: "NVIDIA A100-SXM4-40GB")

    diffusers_mod = types.ModuleType("diffusers")
    diffusers_mod.FluxPipeline = types.SimpleNamespace(
        from_pretrained=lambda *args, **kwargs: _PipeFalso(imagen_pil)
    )

    return {
        "modal": modal_mod,
        "fastapi": fastapi_mod,
        "fastapi.responses": fastapi_responses,
        "torch": torch_mod,
        "diffusers": diffusers_mod,
    }


def _version_parcheada(nombre):
    if nombre in _VERSIONES_DOBLES:
        return _VERSIONES_DOBLES[nombre]
    return _VERSION_REAL(nombre)


@contextlib.contextmanager
def _cargar_app(imagen_pil=GRILLA_PIL):
    """Carga modal-logo/app.py en un modulo aislado con dobles de modal/fastapi/torch/diffusers."""
    dobles = _armar_dobles(imagen_pil)
    nombre_mod = "_modal_logo_app_sin_prompt"
    with mock.patch.dict(sys.modules, dobles), mock.patch.object(
        importlib.metadata, "version", side_effect=_version_parcheada
    ):
        spec = importlib.util.spec_from_file_location(nombre_mod, APP_PATH)
        modulo = importlib.util.module_from_spec(spec)
        sys.modules[nombre_mod] = modulo
        try:
            spec.loader.exec_module(modulo)
            yield modulo
        finally:
            sys.modules.pop(nombre_mod, None)


def _ejecutar_capturando(fn, *args, **kwargs):
    """(resultado, stdout, stderr, avisos). Los warnings se registran aparte (catch_warnings con record=True): una
    DeprecationWarning de una libreria no ensucia stderr, y un print(..., file=sys.stderr) se sigue capturando.
    `avisos` es el texto de los warnings, que tambien se revisa en busca de centinelas."""
    out, err = io.StringIO(), io.StringIO()
    with warnings.catch_warnings(record=True) as registrados, contextlib.redirect_stdout(out), \
            contextlib.redirect_stderr(err):
        warnings.simplefilter("always")
        res = fn(*args, **kwargs)
        if inspect.isawaitable(res):
            res = asyncio.run(res)
    avisos = "\n".join(str(w.message) for w in registrados)
    return res, out.getvalue(), err.getvalue(), avisos


class AppLogSinDatosUsuario(unittest.TestCase):
    def _verificar_sin_centinelas(self, stdout, stderr, avisos, centinelas, contexto):
        """Busca cada centinela sin distinguir mayusculas. La falla nombra la etiqueta y el canal, sin pegar la salida
        capturada (puede ser un cuerpo de MB o el dato que se esta protegiendo)."""
        canales = (("stdout", stdout.lower()), ("stderr", stderr.lower()), ("warnings", avisos.lower()))
        for etiqueta, valor in centinelas:
            self.assertTrue(valor, f"centinela vacio para {etiqueta}")
            buscado = valor.lower()
            for canal, texto in canales:
                if buscado in texto:
                    self.fail(
                        f"Fuga en {canal} ({contexto}): aparecio el centinela {etiqueta!r} "
                        f"({len(texto)} caracteres en {canal})"
                    )

    def _verificar_registro_unico(self, stdout, stderr, evento, status):
        if stderr != "":
            self.fail(f"Se esperaba stderr vacio en {evento} ({status}), salieron {len(stderr)} caracteres")
        lineas = [linea for linea in stdout.splitlines() if linea.strip()]
        if len(lineas) != 1:
            self.fail(f"Se esperaba 1 linea JSON en stdout para {evento} ({status}), salieron {len(lineas)}")
        try:
            registro = json.loads(lineas[0])
        except json.JSONDecodeError:
            registro = None
        if not isinstance(registro, dict):
            self.fail(f"La linea de stdout de {evento} ({status}) no es un objeto JSON ({len(lineas[0])} caracteres)")
        if registro.get("evento") != evento:
            self.fail(f"La linea de log no es la de {evento} ({status})")
        if status is not None and registro.get("status") != status:
            self.fail(f"La linea de log de {evento} no tiene status {status}")

        clave_evento = (evento, status)
        permitidas = CLAVES_PERMITIDAS[clave_evento]
        extras = set(registro) - permitidas
        self.assertFalse(
            extras,
            f"El log de {evento} (status={status}) tiene claves no permitidas {sorted(extras)}. "
            "Un campo nuevo se agrega solo despues de confirmar que no lleva datos del usuario.",
        )
        return registro

    def test_cargar_log_solo_claves_permitidas_y_sin_fugas(self):
        with _cargar_app() as app_mod:
            flux = app_mod.FluxSchnell()
            _, stdout, stderr, avisos = _ejecutar_capturando(flux.cargar)

        self.assertIsInstance(flux.pipe, _PipeFalso)
        self._verificar_sin_centinelas(
            stdout,
            stderr,
            avisos,
            [("marca", CENTINELA_MARCA), ("prompt", CENTINELA_PROMPT), ("png_header", PREFIJO_PNG_B64)],
            "cargar",
        )
        registro = self._verificar_registro_unico(stdout, stderr, "cargar", None)
        self.assertIsInstance(registro["load_s"], (int, float))

    def test_generar_200_no_loguea_prompt_marca_cuerpo_ni_imagen(self):
        cuerpo = json.dumps({"prompt": CENTINELA_PROMPT}).encode("utf-8")
        with _cargar_app() as app_mod:
            flux = app_mod.FluxSchnell()
            _ejecutar_capturando(flux.cargar)
            resp, stdout, stderr, avisos = _ejecutar_capturando(flux.generar, _RequestFalso(cuerpo))

        self.assertEqual(resp.status_code, 200)
        self.assertEqual(flux.pipe.prompts, [CENTINELA_PROMPT], "el prompt centinela no llego al modelo")
        imagen_b64 = resp.content["imagen"]
        self.assertTrue(imagen_b64.startswith(PREFIJO_PNG_B64))
        self.assertGreater(len(imagen_b64), 64)

        self._verificar_sin_centinelas(
            stdout,
            stderr,
            avisos,
            [
                ("prompt", CENTINELA_PROMPT),
                ("marca", CENTINELA_MARCA),
                ("detalle_prompt", CENTINELA_DETALLE),
                ("cuerpo", cuerpo.decode("utf-8")),
                ("imagen_b64_completa", imagen_b64),
                ("imagen_b64_64", imagen_b64[:64]),
                ("png_header", PREFIJO_PNG_B64),
            ],
            "generar 200",
        )
        registro = self._verificar_registro_unico(stdout, stderr, "generar", 200)
        self.assertEqual(registro["gpu_name"], "NVIDIA A100-SXM4-40GB")

    def test_generar_400_no_loguea_prompt_marca_cuerpo_ni_detalle(self):
        casos = [
            (
                "prompt_largo",
                json.dumps({"prompt": f"{CENTINELA_PROMPT} " + ("x" * 2050)}).encode("utf-8"),
                "prompt_largo",
            ),
            (
                "json_roto",
                f'{{"prompt": "{CENTINELA_PROMPT}"'.encode("utf-8"),
                "json",
            ),
            (
                "campo_extra",
                json.dumps({"prompt": CENTINELA_PROMPT, "extra": CENTINELA_MARCA}).encode("utf-8"),
                "campo_extra:extra",
            ),
        ]
        with _cargar_app() as app_mod:
            flux = app_mod.FluxSchnell()
            _ejecutar_capturando(flux.cargar)
            for nombre_caso, cuerpo, codigo_esperado in casos:
                with self.subTest(caso=nombre_caso):
                    resp, stdout, stderr, avisos = _ejecutar_capturando(flux.generar, _RequestFalso(cuerpo))
                    self.assertEqual(resp.status_code, 400)
                    self.assertEqual(resp.content["error"], codigo_esperado)
                    self.assertEqual(flux.pipe.prompts, [], "un pedido invalido no tiene que llegar al modelo")
                    detalle_error = resp.content["detalle"]
                    self.assertTrue(detalle_error)
                    self.assertNotEqual(detalle_error, codigo_esperado)

                    self._verificar_sin_centinelas(
                        stdout,
                        stderr,
                        avisos,
                        [
                            ("prompt", CENTINELA_PROMPT),
                            ("marca", CENTINELA_MARCA),
                            ("detalle_prompt", CENTINELA_DETALLE),
                            ("cuerpo", cuerpo.decode("utf-8")),
                            ("error_detalle", detalle_error),
                        ],
                        f"generar 400 ({nombre_caso})",
                    )
                    registro = self._verificar_registro_unico(stdout, stderr, "generar", 400)
                    # S2: el log lleva el codigo sin la clave del pedido (la respuesta lo lleva completo)
                    self.assertEqual(registro["error"], codigo_esperado.split(":")[0])

    def test_procesar_200_y_400_no_loguean_cuerpo_imagen_marca_ni_payload(self):
        self.assertIs(sys.modules["afterhours_logo.pedidos"], pedidos)
        self.assertIs(sys.modules["afterhours_logo.servicio"], servicio)

        cuerpo_200 = json.dumps({
            "imagen": GRILLA_B64,
            "detail": "simple",
            "texture": "clean",
        }).encode("utf-8")
        cuerpo_400 = json.dumps({
            "imagen": GRILLA_B64,
            "detail": CENTINELA_MARCA,
            "texture": "clean",
        }).encode("utf-8")

        with _cargar_app() as app_mod:
            resp_200, out_200, err_200, av_200 = _ejecutar_capturando(app_mod.procesar, _RequestFalso(cuerpo_200))
            resp_400, out_400, err_400, av_400 = _ejecutar_capturando(app_mod.procesar, _RequestFalso(cuerpo_400))

        self.assertEqual(resp_200.status_code, 200)
        self.assertEqual(resp_200.content["entregables"], 1)
        self.assertGreater(len(GRILLA_B64), 64)
        self.assertTrue(GRILLA_B64.startswith(PREFIJO_PNG_B64))
        self._verificar_sin_centinelas(
            out_200,
            err_200,
            av_200,
            [
                ("cuerpo_200", cuerpo_200.decode("utf-8")),
                ("imagen_b64_completa", GRILLA_B64),
                ("imagen_b64_64", GRILLA_B64[:64]),
                ("png_header", PREFIJO_PNG_B64),
                ("svg_payload", "<svg"),
            ],
            "procesar 200",
        )
        reg_200 = self._verificar_registro_unico(out_200, err_200, "procesar", 200)
        self.assertIsNone(reg_200["error"])
        self.assertEqual(reg_200["entregables"], 1)
        self.assertIsInstance(reg_200["ms"], (int, float))

        self.assertEqual(resp_400.status_code, 400)
        self.assertEqual(resp_400.content["error"], "detail")
        self._verificar_sin_centinelas(
            out_400,
            err_400,
            av_400,
            [
                ("marca", CENTINELA_MARCA),
                ("cuerpo_400", cuerpo_400.decode("utf-8")),
                ("imagen_b64_completa", GRILLA_B64),
                ("imagen_b64_64", GRILLA_B64[:64]),
                ("png_header", PREFIJO_PNG_B64),
                ("error_detalle", resp_400.content["detalle"]),
            ],
            "procesar 400",
        )
        reg_400 = self._verificar_registro_unico(out_400, err_400, "procesar", 400)
        self.assertEqual(reg_400["error"], "detail")
        self.assertIsNone(reg_400["entregables"])

    def test_nombre_200_y_400_no_loguean_el_nombre_ni_los_contornos(self):
        """Paso 10: el nombre de la marca (el texto del pedido) no va al log, ni transformado ni en contornos."""
        cuerpo_200 = json.dumps({"par": 2, "texto": CENTINELA_MARCA, "tratamiento": "minusculas-normal"}).encode()
        cuerpo_largo = json.dumps({"par": 2, "texto": CENTINELA_MARCA * 2, "tratamiento": "titulo-normal"}).encode()
        cuerpo_glifo = json.dumps({"par": 2, "texto": CENTINELA_MARCA[:20] + "中",
                                   "tratamiento": "mayusculas-normal"}).encode()
        with mock.patch.dict("os.environ", {"AH_FUENTES": str(FIXTURE_FUENTES)}), _cargar_app() as app_mod:
            r200, out200, err200, av200 = _ejecutar_capturando(app_mod.nombre, _RequestFalso(cuerpo_200))
            casos400 = [(c, *_ejecutar_capturando(app_mod.nombre, _RequestFalso(c)))
                        for c in (cuerpo_largo, cuerpo_glifo)]

        self.assertEqual(r200.status_code, 200)
        self.assertEqual(r200.content["texto"], CENTINELA_MARCA.lower())
        primer_d = r200.content["glifos"][0]["d"]
        self.assertTrue(primer_d.startswith("M"))
        self._verificar_sin_centinelas(out200, err200, av200, [
            ("marca", CENTINELA_MARCA), ("marca_transformada", CENTINELA_MARCA.lower()),
            ("cuerpo", cuerpo_200.decode()), ("primer_d", primer_d), ("fragmento_marca", CENTINELA_MARCA[6:20])],
            "nombre 200")
        reg = self._verificar_registro_unico(out200, err200, "nombre", 200)
        self.assertEqual((reg["par"], reg["tratamiento"], reg["glifos"], reg["error"]),
                         (2, "minusculas-normal", len(CENTINELA_MARCA), None))

        for (cuerpo, resp, out, err, av), codigo in zip(casos400, ("texto_largo", "glifo_faltante")):
            with self.subTest(codigo=codigo):
                self.assertEqual(resp.status_code, 400)
                self.assertEqual(resp.content["error"], codigo)
                self._verificar_sin_centinelas(out, err, av, [
                    ("marca", CENTINELA_MARCA[:20]), ("cuerpo", cuerpo.decode()),
                    ("error_detalle", resp.content["detalle"]), ("caracter_faltante", "中")], f"nombre 400 ({codigo})")
                reg = self._verificar_registro_unico(out, err, "nombre", 400)
                self.assertEqual((reg["error"], reg["glifos"]), (codigo, None))
                if codigo == "glifo_faltante":
                    # S1: el caracter que falta sale en su campo, no en el detalle
                    self.assertEqual(resp.content["faltan"], ["中"])
                    self.assertNotIn("中", resp.content["detalle"])

    def test_the_other_codes_with_a_field_name_keep_it_in_the_log(self):
        """S2: solo `campo_extra:<clave>` pierde la clave; `falta:` y `tipo:` llevan nombres fijos y se loguean enteros."""
        casos = [(json.dumps({"par": 2, "texto": 3, "tratamiento": "titulo-normal"}).encode(), "tipo:texto"),
                 (json.dumps({"par": 2, "tratamiento": "titulo-normal"}).encode(), "falta:texto")]
        with mock.patch.dict("os.environ", {"AH_FUENTES": str(FIXTURE_FUENTES)}), _cargar_app() as app_mod:
            for cuerpo, codigo in casos:
                with self.subTest(codigo=codigo):
                    resp, out, err, av = _ejecutar_capturando(app_mod.nombre, _RequestFalso(cuerpo))
                    self.assertEqual(resp.content["error"], codigo)
                    self.assertEqual(self._verificar_registro_unico(out, err, "nombre", 400)["error"], codigo)

    def test_campo_extra_keeps_the_key_out_of_the_log_in_every_endpoint(self):
        """S2: el nombre de una clave extra viene del pedido: la respuesta lo puede llevar, el log no."""
        generar = json.dumps({"prompt": CENTINELA_PROMPT, CENTINELA_MARCA: 1}).encode()
        procesar = json.dumps({"imagen": GRILLA_B64, "detail": "simple", "texture": "clean", CENTINELA_MARCA: 1}).encode()
        nombre = json.dumps({"par": 2, "texto": "ok", "tratamiento": "titulo-normal", CENTINELA_MARCA: 1}).encode()
        with mock.patch.dict("os.environ", {"AH_FUENTES": str(FIXTURE_FUENTES)}), _cargar_app() as app_mod:
            flux = app_mod.FluxSchnell()
            _ejecutar_capturando(flux.cargar)
            casos = [("generar", flux.generar, generar), ("procesar", app_mod.procesar, procesar),
                     ("nombre", app_mod.nombre, nombre)]
            for evento, funcion, cuerpo in casos:
                with self.subTest(evento=evento):
                    resp, out, err, av = _ejecutar_capturando(funcion, _RequestFalso(cuerpo))
                    self.assertEqual(resp.status_code, 400)
                    self.assertEqual(resp.content["error"], f"campo_extra:{CENTINELA_MARCA}")
                    self._verificar_sin_centinelas(out, err, av, [("clave_extra", CENTINELA_MARCA)],
                                                   f"{evento} con una clave de mas")
                    self.assertEqual(self._verificar_registro_unico(out, err, evento, 400)["error"], "campo_extra")


if __name__ == "__main__":
    unittest.main()
