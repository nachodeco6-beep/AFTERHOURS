"""W6, paso 7: lectura de los pedidos HTTP de la app de Modal (modal-logo/app.py). Solo biblioteca estandar: lo importa
tambien el contenedor de GPU (FluxSchnell), que no tiene numpy, vtracer ni resvg.

Un pedido mal armado es un ErrorPedido con un `codigo` estable; app.py lo responde como 400 {"error", "detalle"}:
    cuerpo_grande   el cuerpo pasa de MAX_CUERPO bytes
    json            el cuerpo no es JSON (UTF-8)
    no_objeto       el JSON no es un objeto
    falta:<campo>   falta un campo obligatorio
    campo_extra:<c> un campo que el endpoint no conoce
    tipo:<campo>    el campo no tiene el tipo esperado
    prompt_vacio    /generar: prompt vacio o solo espacios
    prompt_largo    /generar: prompt de mas de MAX_PROMPT caracteres (el corte de buildLogoPrompt, paso 2)
Los de /procesar (base64, imagen, tamano, detail, texture) estan en servicio.py y los de /nombre en nombre.py.
"""

import json

MAX_CUERPO = 8 * 2 ** 20   # una grilla de 1024x1024 en PNG y en base64 ronda 1-2 MB; 8 MiB deja margen
MAX_PROMPT = 2048          # caracteres (worker-ai/src/logo-prompt.ts corta en 2048)
CAMPOS_GENERAR = ("prompt",)


class ErrorPedido(ValueError):
    """`datos` (opcional): campos que van aparte en la respuesta 400 (por ejemplo `faltan`). No entran en el mensaje de
    la excepcion ni en el `detalle`: lo que viene del usuario va ahi y no en el texto."""

    def __init__(self, codigo, detalle, datos=None):
        super().__init__(f"{codigo}: {detalle}")
        self.codigo = codigo
        self.detalle = detalle
        self.datos = dict(datos or {})

    def respuesta(self):
        return {"error": self.codigo, "detalle": self.detalle, **self.datos}


def codigo_log(codigo):
    """El codigo de error tal como va al log: `campo_extra:<clave>` pierde la clave (la pone el cliente) y el resto
    queda igual. La respuesta HTTP sigue llevando el codigo completo."""
    if isinstance(codigo, str) and codigo.startswith("campo_extra:"):
        return "campo_extra"
    return codigo


def leer_json(cuerpo, maximo=MAX_CUERPO):
    """bytes del cuerpo -> dict. ErrorPedido si pasa de `maximo` bytes, no es JSON o no es un objeto."""
    if len(cuerpo) > maximo:
        raise ErrorPedido("cuerpo_grande", f"el cuerpo mide {len(cuerpo)} bytes (maximo {maximo})")
    try:
        obj = json.loads(cuerpo.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as e:
        raise ErrorPedido("json", f"el cuerpo no es JSON: {e}") from e
    if not isinstance(obj, dict):
        raise ErrorPedido("no_objeto", f"se esperaba un objeto JSON, llego {type(obj).__name__}")
    return obj


def campos_exactos(obj, campos, opcionales=()):
    """Exactamente esos campos (mas los opcionales): el primero que falta y despues el primero que sobra (en orden),
    como ErrorPedido."""
    for campo in campos:
        if campo not in obj:
            raise ErrorPedido(f"falta:{campo}", f"falta el campo {campo!r}")
    for campo in obj:
        if campo not in campos and campo not in opcionales:
            raise ErrorPedido(f"campo_extra:{campo}", f"campo desconocido {campo!r} "
                                                      f"(se esperaba {[*campos, *opcionales]})")


def leer_generar(obj):
    """{"prompt": str} -> el prompt. El servidor pone la seed, los steps y el tamano."""
    campos_exactos(obj, CAMPOS_GENERAR)
    prompt = obj["prompt"]
    if not isinstance(prompt, str):
        raise ErrorPedido("tipo:prompt", f"prompt tiene que ser texto, llego {type(prompt).__name__}")
    if not prompt.strip():
        raise ErrorPedido("prompt_vacio", "el prompt esta vacio")
    if len(prompt) > MAX_PROMPT:
        raise ErrorPedido("prompt_largo", f"el prompt mide {len(prompt)} caracteres (maximo {MAX_PROMPT})")
    return prompt
