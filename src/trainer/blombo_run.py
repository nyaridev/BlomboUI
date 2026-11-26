"""BlomboUI's launcher for ai-toolkit's run.py (ADR-0023).

    python blombo_run.py <ai-toolkit folder> <config.json>

Runs ai-toolkit's own run.py unchanged, with two patches for BlomboUI's job folder layout:

- ai-toolkit keeps its curve data (loss_log.db) next to the trained LoRAs, and BlomboUI keeps
  it in the job's logs/ folder, so UILogger is pointed at BLOMBO_LOSS_LOG.
- BlomboUI names the process "output", so the LoRAs land in <job>/output/. ai-toolkit names
  checkpoints after the job but looks them up by the process name when it resumes, so resume
  is pointed at the job's name.

Each patch is applied when run.py first imports its module, never earlier: run.py sets things
up before torch loads. If a newer ai-toolkit changed what a patch hooks into, the run goes on
without it and the log says so: the curve log stays in the output folder (BlomboUI looks there
too), or Continue training starts over.
"""

import importlib.abc
import importlib.util
import os
import runpy
import sys


class PatchOnImport(importlib.abc.MetaPathFinder):
    """Runs `patch(module)` right after `name` is first imported."""

    def __init__(self, name, patch, warning):
        self.name, self.patch, self.warning = name, patch, warning

    def find_spec(self, fullname, path=None, target=None):
        if fullname != self.name:
            return None
        sys.meta_path.remove(self)
        spec = importlib.util.find_spec(fullname)
        if spec is None or spec.loader is None:
            print(f"BlomboUI: {self.warning} ({fullname} not found).", flush=True)
            return spec
        exec_module = spec.loader.exec_module

        def run_then_patch(module):
            exec_module(module)
            try:
                self.patch(module)
            except Exception as error:  # noqa: BLE001 - the run goes on without the patch
                print(f"BlomboUI: {self.warning} ({error}).", flush=True)

        spec.loader.exec_module = run_then_patch
        return spec


def point_loss_log(path):
    def patch(module):
        original = module.UILogger.__init__

        def init(self, log_file=None, *args, **kwargs):
            original(self, path, *args, **kwargs)

        module.UILogger.__init__ = init

    return patch


def resume_by_job_name(module):
    cls = module.BaseSDTrainProcess
    original = cls.get_latest_save_path

    def get_latest_save_path(self, name=None, *args, **kwargs):
        if name in (self.name, f"{self.name}_LoRA"):
            name = self.job.name + name[len(self.name) :]
        return original(self, name, *args, **kwargs)

    cls.get_latest_save_path = get_latest_save_path


def main():
    source, config = sys.argv[1], sys.argv[2]
    os.chdir(source)
    sys.path.insert(0, source)
    if os.environ.get("BLOMBO_LOSS_LOG"):
        sys.meta_path.insert(
            0,
            PatchOnImport(
                "toolkit.logging_aitk",
                point_loss_log(os.environ["BLOMBO_LOSS_LOG"]),
                "the curve log stays in the output folder",
            ),
        )
    sys.meta_path.insert(
        0,
        PatchOnImport(
            "jobs.process.BaseSDTrainProcess",
            resume_by_job_name,
            "Continue training will start over",
        ),
    )
    sys.argv = ["run.py", config]
    runpy.run_path(os.path.join(source, "run.py"), run_name="__main__")


if __name__ == "__main__":
    main()
