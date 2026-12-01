"""BlomboUI's launcher for OneTrainer (ADR-0024 §2).

    python blombo_onetrainer.py <OneTrainer folder> <config.json> <logs folder>

Does what OneTrainer's scripts/train.py does (the config file in, create_trainer, start, train,
end), plus what BlomboUI needs from a detached run, since train.py's TrainCommands can't be
reached from outside the process:

- status: <logs>/status.json, written atomically at most once a second and on every change of
  state: the state, OneTrainer's status text, the step, epoch, epoch step, epoch length,
  epochs, seconds per step and, at the end, an error.
- control: <logs>/control.json, read twice a second. Its counters (stop, save, backup, sample)
  only grow; each one that went up is one call on TrainCommands. `stopSave` says what a stop
  does: with it, end() runs with the final LoRA written into save/ under OneTrainer's own save
  name, and its backup_before_save backup is what Continue starts from; without it, nothing is
  written after the stop.
- done: when every epoch trained without a stop, end() runs as in train.py and the final LoRA
  goes to output_model_destination.
- the trigger word (BLOMBO_TRIGGER): put in front of a caption that doesn't hold it as a tag,
  before tag dropout and shuffling, so Keep first tags keeps it. The one change to how
  OneTrainer trains.

Nothing in OneTrainer's folder is changed. The Hugging Face key arrives only as HF_TOKEN.
"""

import json
import os
import sys
import threading
import time
import traceback

STATE_FILE = "status.json"
CONTROL_FILE = "control.json"


class Status:
    """status.json, written whole and atomically (BlomboUI may be reading it)."""

    def __init__(self, logs: str):
        self.path = os.path.join(logs, STATE_FILE)
        self.data = {
            "state": "loading",
            "status": "starting",
            "step": 0,
            "epoch": 0,
            "epochStep": 0,
            "epochLength": 0,
            "epochs": 0,
            "secondsPerStep": None,
            "error": None,
            "time": time.time(),
        }
        self.last_write = 0.0
        self.step_times: list[tuple[int, float]] = []
        self.lock = threading.Lock()

    def update(self, force: bool = False, **values):
        with self.lock:
            if values.get("step") is not None and values["step"] != self.data["step"]:
                now = time.time()
                self.step_times.append((values["step"], now))
                self.step_times = self.step_times[-21:]
                if len(self.step_times) > 1:
                    (s0, t0), (s1, t1) = self.step_times[0], self.step_times[-1]
                    values["secondsPerStep"] = (t1 - t0) / max(1, s1 - s0)
            self.data.update(values)
            self.data["time"] = time.time()
            if force or time.time() - self.last_write >= 1.0:
                self._write()

    def _write(self):
        tmp = f"{self.path}.{os.getpid()}.tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(self.data, f)
        for attempt in range(20):
            try:
                os.replace(tmp, self.path)
                break
            except PermissionError:
                # Windows: the reader has it open for a moment.
                time.sleep(0.05 * (attempt + 1))
        self.last_write = time.time()


def watch_control(logs: str, commands, wants: dict, stop_event: threading.Event):
    """Turns each counter in control.json that went up into a TrainCommands call."""
    path = os.path.join(logs, CONTROL_FILE)
    seen = {"stop": 0, "save": 0, "backup": 0, "sample": 0}
    while not stop_event.wait(0.5):
        try:
            with open(path, encoding="utf-8") as f:
                control = json.load(f)
        except (OSError, ValueError):
            continue
        wants["stopSave"] = bool(control.get("stopSave", False))
        for key, call in (
            ("save", commands.save),
            ("backup", commands.backup),
            ("sample", commands.sample_default),
            ("stop", commands.stop),
        ):
            count = int(control.get(key, 0) or 0)
            if count > seen[key]:
                seen[key] = count
                call()


def install_trigger(trigger: str):
    """Puts `trigger` in front of every caption that doesn't hold it as a tag (see the top)."""
    from mgds.PipelineModule import PipelineModule
    from mgds.pipelineModuleTypes.RandomAccessPipelineModule import RandomAccessPipelineModule

    from modules.dataLoader.mixin.DataLoaderText2ImageMixin import DataLoaderText2ImageMixin

    class AddTrigger(PipelineModule, RandomAccessPipelineModule):
        def __init__(self):
            super().__init__()

        def length(self) -> int:
            return self._get_previous_length("prompt")

        def get_inputs(self) -> list[str]:
            return ["prompt", "concept.text.tag_delimiter"]

        def get_outputs(self) -> list[str]:
            return ["prompt"]

        def get_item(self, variation: int, index: int, requested_name: str = None) -> dict:
            text = self._get_previous_item(variation, "prompt", index) or ""
            delimiter = self._get_previous_item(variation, "concept.text.tag_delimiter", index) or ","
            tags = [t.strip() for t in text.split(delimiter)]
            if trigger not in tags:
                text = f"{trigger}{delimiter} {text}" if text.strip() else trigger
            return {"prompt": text}

    original = DataLoaderText2ImageMixin._augmentation_modules

    def augmentation_modules(self, config):
        return [AddTrigger(), *original(self, config)]

    DataLoaderText2ImageMixin._augmentation_modules = augmentation_modules


def main():
    onetrainer, config_path, logs = (os.path.abspath(a) for a in sys.argv[1:4])
    status = Status(logs)
    status.update(force=True)

    # OneTrainer reads some of its files (model specs) relative to its own folder, as train.py
    # runs from there.
    os.chdir(onetrainer)
    sys.path.insert(0, onetrainer)

    try:
        from modules.util import create
        from modules.util.callbacks.TrainCallbacks import TrainCallbacks
        from modules.util.commands.TrainCommands import TrainCommands
        from modules.util.config.TrainConfig import TrainConfig
        from modules.util.time_util import get_string_timestamp

        trigger = os.environ.get("BLOMBO_TRIGGER", "").strip()
        if trigger:
            install_trigger(trigger)

        def on_progress(progress, epoch_length, epochs):
            state = status.data["state"]
            status.update(
                state="training" if state == "loading" else state,
                step=progress.global_step,
                epoch=progress.epoch,
                epochStep=progress.epoch_step,
                epochLength=epoch_length,
                epochs=epochs,
            )

        def on_status(text):
            status.update(force=True, status=text)

        callbacks = TrainCallbacks(on_update_train_progress=on_progress, on_update_status=on_status)
        commands = TrainCommands()

        config = TrainConfig.default_values()
        with open(config_path, encoding="utf-8") as f:
            config.from_dict(json.load(f), migrate=False)

        wants = {"stopSave": False}
        stop_watching = threading.Event()
        watcher = threading.Thread(
            target=watch_control, args=(logs, commands, wants, stop_watching), daemon=True
        )
        watcher.start()

        trainer = create.create_trainer(config, callbacks, commands)
        trainer.start()
        status.update(force=True, epochs=config.epochs)
        trainer.train()
        stopped = commands.get_stop_command()
        stop_watching.set()

        if not stopped:
            status.update(force=True, state="saving")
            trainer.end()
            status.update(force=True, state="done", status="done")
        elif wants["stopSave"]:
            status.update(force=True, state="saving")
            progress = trainer.model.train_progress
            config.output_model_destination = os.path.join(
                config.workspace_dir,
                "save",
                f"{config.save_filename_prefix}{get_string_timestamp()}-save-"
                f"{progress.filename_string()}{config.output_model_format.file_extension()}",
            )
            trainer.end()
            status.update(force=True, state="stopped", status="stopped")
        else:
            trainer.tensorboard.close()
            status.update(force=True, state="stopped", status="stopped")
    except BaseException as error:
        traceback.print_exc()
        message = f"{type(error).__name__}: {error}".strip()
        status.update(force=True, state="error", error=message[:2000])
        sys.stdout.flush()
        os._exit(1)

    sys.stdout.flush()
    # Dataloader workers and OneTrainer's threads would keep the process up.
    os._exit(0)


if __name__ == "__main__":
    main()
