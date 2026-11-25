"""BlomboUI's launcher for ai-toolkit's run.py (ADR-0023).

    python blombo_run.py <ai-toolkit folder> <config.json>

Runs ai-toolkit's own run.py unchanged. The one difference: ai-toolkit keeps its curve data
(loss_log.db) next to the trained LoRAs, and BlomboUI keeps it in the job's logs/ folder, so
UILogger is pointed at BLOMBO_LOSS_LOG before the run starts. If a newer ai-toolkit changed
UILogger, the log stays where ai-toolkit puts it and this says so; BlomboUI looks there too.
"""

import os
import runpy
import sys


def point_loss_log(path):
    try:
        import toolkit.logging_aitk as logging_aitk

        original = logging_aitk.UILogger.__init__

        def init(self, log_file=None, *args, **kwargs):
            original(self, path, *args, **kwargs)

        logging_aitk.UILogger.__init__ = init
    except Exception as error:  # noqa: BLE001 - any failure just keeps ai-toolkit's place
        print(f"BlomboUI: the curve log stays in the output folder ({error}).", flush=True)


def main():
    source, config = sys.argv[1], sys.argv[2]
    os.chdir(source)
    sys.path.insert(0, source)
    if os.environ.get("BLOMBO_LOSS_LOG"):
        point_loss_log(os.environ["BLOMBO_LOSS_LOG"])
    sys.argv = ["run.py", config]
    runpy.run_path(os.path.join(source, "run.py"), run_name="__main__")


if __name__ == "__main__":
    main()
