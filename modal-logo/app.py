"""W6, paso 7: la app de Modal del logo. Dos endpoints web, los dos POST y con proxy auth (Modal-Key y Modal-Secret en
las cabeceras; sin ellas Modal responde 401 antes de llegar a este codigo):

    FluxSchnell.generar  GPU (A100 de 40 u 80 GB, D28.7: nunca L4). {"prompt"} -> grilla 2x2 de FLUX.1 schnell en PNG
                         (base64), con la seed, los tokens de CLIP y de T5 y los tiempos.
    procesar             CPU. {"imagen", "detail", "texture"} -> pasos 3 a 6 (afterhours_logo/servicio.py).

Un pedido mal armado -> 400 {"error", "detalle"} (afterhours_logo/pedidos.py y servicio.py). Lo demas es un error
nuestro (500). El log lleva conteos y tiempos, nunca el prompt (trae el `subject` del usuario).

Solo `modal serve` (efimero) hasta W4: `modal deploy` es publicar y pide permiso.

FLUX: el mismo modelo, revision, paquetes y volumen con los pesos que afterhours-ai/modal/flux_schnell.py (L0, no se
toca); la imagen de GPU repite la de L0 capa por capa para reusar lo construido y le suma fastapi. La de CPU usa Python
3.14 y requirements.txt, las versiones con las que se probo la paridad en Windows (la paridad en Linux es el paso 7b).
fastapi va solo en las imagenes (lo pide fastapi_endpoint): no esta en requirements.txt ni en el venv local.
"""

from __future__ import annotations  # las anotaciones con Request quedan como texto: local no hace falta fastapi

import base64
import io
import json
import os
import secrets
import time
from pathlib import Path

import modal

APP_NAME = "afterhours-logo"
AQUI = Path(__file__).resolve().parent
PAQUETE = AQUI / "afterhours_logo"
REQUIREMENTS = AQUI / "requirements.txt"
REMOTO_PAQUETE = "/root/afterhours_logo"
FASTAPI = "fastapi[standard]==0.162.0"  # 23/10/2026 en PyPI
PYTHON_CPU = "3.14"
PYTHON_GPU = "3.12"   # la de L0

# FLUX.1 schnell: lo de afterhours-ai/modal/flux_schnell.py (L0).
MODEL_ID = "black-forest-labs/FLUX.1-schnell"
MODEL_REVISION = "741f7c3ce8b383c54771c7003378a50191e9efe9"
VOLUME_NAME = "l0-flux-schnell"
CACHE_DIR = "/cache"
MAX_SEQUENCE_LENGTH = 256   # tope de tokens de T5 en schnell
CLIP_TEXTO = 75             # lo que lee CLIP sin BOS ni EOS (77 en total)
PACKAGES_FLUX = ["torch==2.15.0", "diffusers==0.43.0", "transformers==5.23.0", "accelerate==1.15.0",
                 "sentencepiece==0.2.3", "safetensors==0.8.0", "huggingface-hub==2.4.0", "protobuf==7.36.2"]
GPUS = ["A100-40GB", "A100-80GB"]   # D28.7
STEPS = 4
LADO = 1024

CPU_PROCESAR = 1.0      # plan de W6, seccion 5: unos 3 s de 1 nucleo y 1 GiB por logo (se mide en el 7b)
MEMORIA_PROCESAR = 1024
TIMEOUT_PROCESAR = 120
TIMEOUT_GPU = 300
SCALEDOWN_GPU = 30      # el de L0: la segunda llamada del paso 9 la agarra caliente; sin contenedor caliente fijo


def imagen_cpu():
    """La imagen de /procesar (la reusa la paridad del 7b, afterhours-ai/modal/paridad_w6.py)."""
    return (modal.Image.debian_slim(python_version=PYTHON_CPU)
            .uv_pip_install(requirements=[str(REQUIREMENTS)])
            .uv_pip_install(FASTAPI))


def imagen_gpu():
    return (modal.Image.debian_slim(python_version=PYTHON_GPU)
            .uv_pip_install(*PACKAGES_FLUX)
            .env({"HF_HUB_CACHE": CACHE_DIR})
            .uv_pip_install(FASTAPI))


imagen_procesar = imagen_cpu().add_local_dir(PAQUETE, REMOTO_PAQUETE)
imagen_flux = imagen_gpu().add_local_dir(PAQUETE, REMOTO_PAQUETE)

with imagen_procesar.imports():
    from fastapi import Request
    from fastapi.responses import JSONResponse

app = modal.App(APP_NAME)
volume = modal.Volume.from_name(VOLUME_NAME)


def _log(evento, **datos):
    print(json.dumps({"evento": evento, **datos}, ensure_ascii=False), flush=True)


@app.function(image=imagen_procesar, cpu=CPU_PROCESAR, memory=MEMORIA_PROCESAR, timeout=TIMEOUT_PROCESAR)
@modal.fastapi_endpoint(method="POST", requires_proxy_auth=True)
async def procesar(request: Request):
    from afterhours_logo import servicio

    inicio = time.perf_counter()
    status, payload = servicio.atender_procesar(await request.body())
    _log("procesar", status=status, error=payload.get("error"), entregables=payload.get("entregables"),
         ms=round((time.perf_counter() - inicio) * 1000, 1))
    return JSONResponse(payload, status_code=status)


@app.cls(image=imagen_flux, gpu=GPUS, volumes={CACHE_DIR: volume}, timeout=TIMEOUT_GPU, scaledown_window=SCALEDOWN_GPU)
class FluxSchnell:
    @modal.enter()
    def cargar(self):
        import torch
        from diffusers import FluxPipeline

        inicio = time.monotonic()
        self.pipe = FluxPipeline.from_pretrained(MODEL_ID, revision=MODEL_REVISION, torch_dtype=torch.bfloat16,
                                                 local_files_only=True).to("cuda")
        self.load_s = round(time.monotonic() - inicio, 2)
        self.llamadas = 0
        _log("cargar", load_s=self.load_s)

    @modal.fastapi_endpoint(method="POST", requires_proxy_auth=True)
    async def generar(self, request: Request):
        import importlib.metadata as metadata

        import torch
        from afterhours_logo import pedidos
        from fastapi.responses import JSONResponse

        try:
            prompt = pedidos.leer_generar(pedidos.leer_json(await request.body()))
        except pedidos.ErrorPedido as e:
            _log("generar", status=400, error=e.codigo)
            return JSONResponse(e.respuesta(), status_code=400)
        self.llamadas += 1
        seed = secrets.randbits(31)
        clip_tokens = len(self.pipe.tokenizer(prompt, add_special_tokens=False).input_ids)
        t5_tokens = len(self.pipe.tokenizer_2(prompt).input_ids)
        inicio = time.monotonic()
        resultado = self.pipe(prompt, num_inference_steps=STEPS, guidance_scale=0.0, width=LADO, height=LADO,
                              max_sequence_length=MAX_SEQUENCE_LENGTH, generator=torch.Generator("cpu").manual_seed(seed))
        infer_s = round(time.monotonic() - inicio, 3)
        buffer = io.BytesIO()
        resultado.images[0].save(buffer, format="PNG")
        datos = {"seed": seed, "steps": STEPS, "clip_tokens": clip_tokens, "clip_truncado": clip_tokens > CLIP_TEXTO,
                 "t5_tokens": t5_tokens, "t5_truncado": t5_tokens > MAX_SEQUENCE_LENGTH, "infer_s": infer_s,
                 "load_s": self.load_s, "llamada_en_contenedor": self.llamadas,
                 "container": os.environ.get("MODAL_TASK_ID"), "gpu_name": torch.cuda.get_device_name(0)}
        _log("generar", status=200, **datos)
        return JSONResponse({"imagen": base64.b64encode(buffer.getvalue()).decode("ascii"), "formato": "png", **datos,
                             "model": MODEL_ID, "revision": MODEL_REVISION,
                             "versiones": {n: metadata.version(n) for n in ("torch", "diffusers", "transformers")}})
