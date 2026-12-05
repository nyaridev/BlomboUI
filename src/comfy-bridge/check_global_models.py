# Self-check of global_models.py against a real ComfyUI's folder_paths (ADR-0026), in one process
# and without starting ComfyUI. Run it with that ComfyUI's Python after a ComfyUI update:
#   <slot>/.venv/Scripts/python.exe src/comfy-bridge/check_global_models.py <slot>/ComfyUI
# Prints the failures and one summary line; exits 1 when any check fails. Not copied into ComfyUI.
import json
import os
import sys
import tempfile

comfy_dir = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else ""
if not os.path.isfile(os.path.join(comfy_dir, "folder_paths.py")):
    sys.exit("Pass the ComfyUI folder (the one with folder_paths.py).")
sys.argv = sys.argv[:1]  # ComfyUI's argument parser must not see ours
sys.path.insert(0, comfy_dir)
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import folder_paths  # noqa: E402
import global_models  # noqa: E402

failures = []
checks = 0


def check(what, ok):
    global checks
    checks += 1
    if not ok:
        failures.append(what)
        print(f"FAIL {what}")


def put(root, rel):
    file = os.path.join(root, *rel.split("/"))
    os.makedirs(os.path.dirname(file), exist_ok=True)
    with open(file, "w") as f:
        f.write("x")
    return file


with tempfile.TemporaryDirectory() as tmp:
    owner = os.path.join(tmp, "owner")  # the profile that shared them
    mine = os.path.join(tmp, "mine")  # the profile ComfyUI runs for
    hero = put(owner, "loras/chars/Hero.safetensors")
    big = put(owner, "unet/flux/Big.gguf")
    face = put(owner, "ultralytics/bbox/face.pt")
    put(owner, "loras/Same.safetensors")
    own_same = put(mine, "loras/Same.safetensors")

    # As Blombo's extra_model_paths.yaml and the custom nodes set them up.
    for key, dirs in {
        "loras": ["loras"],
        "diffusion_models": ["diffusion_models", "unet"],
        "ultralytics": ["ultralytics"],
        "ultralytics_bbox": ["ultralytics/bbox"],
    }.items():
        for d in dirs:
            folder_paths.add_model_folder_path(key, os.path.join(mine, *d.split("/")))
    folder_paths.folder_names_and_paths["unet_gguf"] = (
        folder_paths.get_folder_paths("diffusion_models"),
        {".gguf"},
    )
    folder_paths.folder_names_and_paths["ultralytics_bbox"] = (
        folder_paths.get_folder_paths("ultralytics_bbox"),
        folder_paths.supported_pt_extensions,
    )

    shared = os.path.join(tmp, "global.json")

    def write(models):
        with open(shared, "w", encoding="utf-8") as f:
            json.dump({"version": 1, "models": models, "wildcards": []}, f)
        os.utime(shared, (checks + 10, checks + 10))  # a new mtime even within one tick

    write(
        [
            {"kind": "loras", "name": "chars/Hero.safetensors", "path": hero},
            {"kind": "loras", "name": "Same.safetensors", "path": os.path.join(owner, "loras", "Same.safetensors")},
            {"kind": "diffusion_models", "name": "flux/Big.gguf", "path": big},
            {"kind": "ultralytics", "name": "bbox/face.pt", "path": face},
            {"kind": "loras", "name": "broken"},
        ]
    )
    global_models.install(shared)
    global_models.install(shared)  # a second install must not wrap twice

    sep = os.sep
    loras = folder_paths.get_filename_list("loras")
    check("a shared LoRA is listed", f"chars{sep}Hero.safetensors" in loras)
    check("a name is listed once", loras.count("Same.safetensors") == 1)
    check("a shared LoRA resolves", folder_paths.get_full_path("loras", "chars/Hero.safetensors") == hero)
    check(
        "get_full_path_or_raise finds it",
        folder_paths.get_full_path_or_raise("loras", f"chars{sep}Hero.safetensors") == hero,
    )
    check("the profile's own file wins", folder_paths.get_full_path("loras", "Same.safetensors") == own_same)
    check("GGUF's folder gets a .gguf", f"flux{sep}Big.gguf" in folder_paths.get_filename_list("unet_gguf"))
    check("GGUF's file resolves", folder_paths.get_full_path("unet_gguf", "flux/Big.gguf") == big)
    check(
        "diffusion_models leaves out a .gguf",
        f"flux{sep}Big.gguf" not in folder_paths.get_filename_list("diffusion_models"),
    )
    check("a folder inside a kind folder", "face.pt" in folder_paths.get_filename_list("ultralytics_bbox"))
    check("its kind folder too", f"bbox{sep}face.pt" in folder_paths.get_filename_list("ultralytics"))
    check("an unknown file stays unknown", folder_paths.get_full_path("loras", "nope.safetensors") is None)

    write([{"kind": "loras", "name": "chars/Hero.safetensors", "path": hero}])
    check("a stopped share leaves without a restart", f"flux{sep}Big.gguf" not in folder_paths.get_filename_list("unet_gguf"))
    check("the rest stays", f"chars{sep}Hero.safetensors" in folder_paths.get_filename_list("loras"))
    os.remove(hero)
    check("a missing file doesn't resolve", folder_paths.get_full_path("loras", "chars/Hero.safetensors") is None)

print(f"{checks - len(failures)} of {checks} shared-model checks passed")
sys.exit(1 if failures else 0)
