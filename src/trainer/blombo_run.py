"""BlomboUI's launcher for ai-toolkit's run.py (ADR-0023).

    python blombo_run.py <ai-toolkit folder> <config.json>

Runs ai-toolkit's own run.py unchanged, with these patches:

- ai-toolkit keeps its curve data (loss_log.db) next to the trained LoRAs, and BlomboUI keeps
  it in the job's logs/ folder, so UILogger is pointed at BLOMBO_LOSS_LOG.
- BlomboUI names the process "output", so the LoRAs land in <job>/output/. ai-toolkit names
  checkpoints after the job but looks them up by the process name when it resumes, so resume
  is pointed at the job's name.
- A dataset's text augmentation is OneTrainer's (blombo_captions.py): DatasetConfig keeps the
  entry's `blombo_text`, and a caption from a dataset that has it is made by change_caption.
- A dataset lists some of its images once more past its whole repeats (blombo_extra.py):
  DatasetConfig keeps the entry's `blombo_extra`, and the dataset's file list gets that many.

Each patch is applied when its module is first imported, never earlier: run.py sets things up
before torch loads. They're installed in every process this file starts, the dataloader's
workers too: Windows spawns them, and a spawned worker runs the parent's main script again
before it loads the dataset, so run.py's main() is called from here and this file stays that
script. If a newer ai-toolkit changed what a patch hooks into, the run goes on without it and
the log says so: the curve log stays in the output folder (BlomboUI looks there too), Continue
training starts over, captions are changed as ai-toolkit does it (comma tags, every tag
shuffled, one dropout rate), or a dataset lists its whole repeats only.
"""

import importlib.abc
import importlib.util
import os
import random
import runpy
import sys

from blombo_captions import change_caption, special_matcher, special_tags
from blombo_extra import extra_items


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


def keep_blombo_options(module):
    cls = module.DatasetConfig
    original = cls.__init__

    def init(self, **kwargs):
        original(self, **kwargs)
        self.blombo_text = kwargs.get("blombo_text")
        self.blombo_extra = kwargs.get("blombo_extra", 0)

    cls.__init__ = init


def change_captions(module):
    """get_caption as ai-toolkit has it (caption dropout, the trigger word, random words), with
    the tags changed by change_caption for a dataset that has `blombo_text`."""
    cls = module.CaptionProcessingDTOMixin
    original = cls.get_caption
    inject = module.inject_trigger_into_prompt
    matchers = {}

    def get_caption(
        self, trigger=None, to_replace_list=None, add_if_not_present=False, short_caption=False
    ):
        config = self.dataset_config
        options = getattr(config, "blombo_text", None)
        if not options or short_caption:
            return original(self, trigger, to_replace_list, add_if_not_present, short_caption)
        if trigger is None and self.trigger_word is not None:
            trigger = self.trigger_word
        if trigger is not None and not self.is_reg:
            add_if_not_present = True
        if config.caption_dropout_rate > 0 and not config.cache_text_embeddings:
            if random.random() < config.caption_dropout_rate:
                return ""
        if config.cache_text_embeddings:
            # Encoded once: a dropped tag would stay dropped for the whole run (ai-toolkit
            # skips its own token dropout the same way).
            options = {**options, "dropout": 0}
        delimiter = options.get("delimiter") or ","
        # Compiled once per list of special tags: by what they are, since a config's id can be
        # another dataset's once a copy of it is gone.
        tags = tuple(special_tags(options))
        key = (bool(options.get("regex", False)), tags)
        matcher = matchers.get(key)
        if matcher is None:
            matcher = special_matcher(list(tags), key[0])
            matchers[key] = matcher
        caption = change_caption(self.raw_caption or "", options, random, trigger, matcher)
        caption = inject(caption, trigger, to_replace_list, add_if_not_present)
        if config.random_triggers:
            count = config.random_triggers_max
            if count > 1:
                count = random.randint(0, count)
            if count > 0:
                joiner = delimiter if delimiter.endswith(" ") else delimiter + " "
                words = joiner.join(random.sample(config.random_triggers, count))
                caption = caption + joiner + words if caption else words
        return caption

    cls.get_caption = get_caption


def add_extra_images(module):
    """A dataset with `blombo_extra` lists that many of its images once more (extra_items)."""
    cls = module.AiToolkitDataset
    original = cls._scan_source

    def _scan_source(self, dataset_config, *args, **kwargs):
        before = len(self.file_list)
        result = original(self, dataset_config, *args, **kwargs)
        count = getattr(dataset_config, "blombo_extra", 0)
        if count:
            try:  # the run goes on with the whole repeats
                extra = extra_items(self.file_list[before:], count, random)
                self.file_list.extend(extra)
                print(f"  -  BlomboUI: {len(extra)} of them once more", flush=True)
            except Exception as error:  # noqa: BLE001
                print(f"BlomboUI: this dataset lists its whole repeats only ({error}).", flush=True)
        return result

    cls._scan_source = _scan_source


def install():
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
    sys.meta_path.insert(
        0,
        PatchOnImport(
            "toolkit.config_modules",
            keep_blombo_options,
            "captions are changed as ai-toolkit does it, and datasets list their whole repeats only",
        ),
    )
    sys.meta_path.insert(
        0,
        PatchOnImport(
            "toolkit.data_loader",
            add_extra_images,
            "datasets list their whole repeats only",
        ),
    )
    sys.meta_path.insert(
        0,
        PatchOnImport(
            "toolkit.dataloader_mixins",
            change_captions,
            "captions are changed as ai-toolkit does it",
        ),
    )


# Here, not in main(): a spawned dataloader worker runs this file again (as __mp_main__).
install()


def main():
    source, config = sys.argv[1], sys.argv[2]
    os.chdir(source)
    sys.path.insert(0, source)
    sys.argv = ["run.py", config]
    # Not as __main__: run_path would make run.py the process's main script for the whole run,
    # and spawned workers would run it instead of this file (and miss the patches).
    run = runpy.run_path(os.path.join(source, "run.py"), run_name="blombo_aitk_run")
    run["main"]()


if __name__ == "__main__":
    main()
