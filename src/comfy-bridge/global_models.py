# Shared models (BlomboUI ADR-0026): models a Blombo profile shared with every profile stay where
# they are, so ComfyUI's folders don't hold them. This wraps folder_paths' two lookups: a loader's
# list gets the shared names it doesn't already have (a file in ComfyUI's own folders wins), and a
# shared name resolves to its file. The list is Blombo's global.json, named in blombo.json next to
# this file, reread whenever it changes, so sharing never needs a restart.
import json
import logging
import os

import folder_paths

_HERE = os.path.dirname(os.path.abspath(__file__))
_state = {"file": None, "mtime": None, "models": []}


def _shared():
    """The shared models in Blombo's list: dicts with kind, name (with "/") and path."""
    file = _state["file"]
    if not file:
        return []
    try:
        mtime = os.path.getmtime(file)
    except OSError:
        return []
    if mtime != _state["mtime"]:
        try:
            with open(file, encoding="utf-8-sig") as f:
                models = json.load(f).get("models", [])
            _state["models"] = [
                m
                for m in models
                if isinstance(m, dict) and all(isinstance(m.get(k), str) for k in ("kind", "name", "path"))
            ]
        except Exception as error:  # noqa: BLE001 - a half-written list must not break a loader
            logging.warning(f"[blombo-bridge] couldn't read the shared models list: {error}")
            return _state["models"]
        _state["mtime"] = mtime
    return _state["models"]


def _norm(p):
    return os.path.normcase(os.path.normpath(p))


def _paths(folder_name):
    try:
        return [_norm(p) for p in folder_paths.get_folder_paths(folder_name)]
    except Exception:  # noqa: BLE001 - an unknown folder name
        return []


def shared_names(folder_name):
    """Shared files a loader of `folder_name` reads, as {name in that folder: file}.

    A loader with its own folder name reads the folders of a kind (GGUF's unet_gguf reads
    diffusion_models') or a folder inside one (ultralytics_bbox is ultralytics/bbox), so a shared
    file belongs to it when its kind's folders are, or contain, the loader's folders.
    """
    wanted = _paths(folder_name)
    if not wanted:
        return {}
    try:
        extensions = folder_paths.folder_names_and_paths[folder_paths.map_legacy(folder_name)][1]
    except Exception:  # noqa: BLE001
        extensions = set()
    out = {}
    for model in _shared():
        name = os.path.normpath(model["name"])
        for base in _paths(model["kind"]):
            for folder in wanted:
                if folder == base:
                    rel = name
                elif folder.startswith(base + os.sep):
                    sub = folder[len(base) + 1 :] + os.sep
                    if not os.path.normcase(name).startswith(sub):
                        continue
                    rel = name[len(sub) :]
                else:
                    continue
                if extensions and os.path.splitext(rel)[1].lower() not in extensions:
                    continue
                out.setdefault(rel, model["path"])
    return out


def install(list_file=None):
    """Wrap folder_paths' lookups (once). `list_file` overrides the one named in blombo.json."""
    if list_file is None:
        try:
            with open(os.path.join(_HERE, "blombo.json"), encoding="utf-8-sig") as f:
                list_file = json.load(f).get("global")
        except (OSError, ValueError):
            list_file = None
    _state.update(file=list_file or None, mtime=None, models=[])
    if getattr(folder_paths, "_blombo_shared", False):
        return
    original_list = folder_paths.get_filename_list
    original_full = folder_paths.get_full_path

    def get_filename_list(folder_name):
        names = original_list(folder_name)
        try:
            extra = shared_names(folder_name)
        except Exception as error:  # noqa: BLE001 - never break a loader's list
            logging.warning(f"[blombo-bridge] shared models left out: {error}")
            return names
        have = {os.path.normcase(n) for n in names}
        added = [n for n in extra if os.path.normcase(n) not in have]
        return sorted(names + added) if added else names

    def get_full_path(folder_name, filename):
        found = original_full(folder_name, filename)
        if found is not None:
            return found
        try:
            want = os.path.normcase(os.path.relpath(os.path.join("/", filename), "/"))
            for name, file in shared_names(folder_name).items():
                if os.path.normcase(name) == want and os.path.isfile(file):
                    return file
        except Exception as error:  # noqa: BLE001
            logging.warning(f"[blombo-bridge] couldn't look up a shared model: {error}")
        return None

    # get_full_path_or_raise and ComfyUI's own nodes look these up on the module at call time.
    folder_paths.get_filename_list = get_filename_list
    folder_paths.get_full_path = get_full_path
    folder_paths._blombo_shared = True
