# blombo-bridge: lets BlomboUI open its workflows in this ComfyUI and save them back, and adds the
# few nodes Blombo's built-in workflows need that ComfyUI doesn't have (nodes_h3.py).
# ComfyUI serves ./web and loads web/blombo.js in the browser (ADR-0009).
# BlomboUI copies this folder into custom_nodes/ of the ComfyUIs it manages and keeps it current.

NODE_CLASS_MAPPINGS = {}
NODE_DISPLAY_NAME_MAPPINGS = {}
WEB_DIRECTORY = "./web"

try:  # a node that fails to load must never take the bridge's editing down with it
    from .nodes_h3 import BlomboH3KeepSource

    NODE_CLASS_MAPPINGS["BlomboH3KeepSource"] = BlomboH3KeepSource
    NODE_DISPLAY_NAME_MAPPINGS["BlomboH3KeepSource"] = "Keep the source outside a mask (MiniMax H3)"
except Exception as error:  # noqa: BLE001
    print(f"[blombo-bridge] MiniMax H3 nodes not loaded: {error}")

try:  # models shared from other Blombo profiles (ADR-0026); never takes the bridge down either
    from .global_models import install as _install_shared_models

    _install_shared_models()
except Exception as error:  # noqa: BLE001
    print(f"[blombo-bridge] shared models not loaded: {error}")

__all__ = ["NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS", "WEB_DIRECTORY"]
