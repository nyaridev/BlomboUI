/**
 * A workflow's own picture, video or audio input (a Load Image, Load Video or Load Audio node: the
 * character and the video of a character swap, the song a cover sings). The file is kept with the stage files in the profile, and the value
 * is its name; the queue sends it to ComfyUI's input folder before each run. A value that isn't
 * one of Blombo's files is a name in ComfyUI's input folder, shown as it is.
 */
import { api, stageImageUrl } from "@client/lib/api";
import { useStageVideoInfo } from "@client/lib/queries";
import { Button, DropZone, Field, toast } from "@client/ui";
import type { Binding } from "@shared/workflow/manifest";
import { isStageFile } from "@shared/workflow/stages";
import { useRef, useState } from "react";
import { useValue } from "../state";
import { GalleryPicker, useLastMedia, useLastOutput } from "./stages/images";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** What each kind of input takes, and where its file comes from. */
const KINDS = {
  image: {
    accept: "image/png,image/jpeg,image/webp",
    drop: "Drop an image or click to pick one",
    noLast: "Generate something first",
    icon: "image",
    upload: api.uploadStageImage,
    gallery: api.stageImageFromGallery,
    output: api.stageImageFromOutput,
  },
  video: {
    accept: "video/mp4",
    drop: "Drop a video or click to pick one",
    noLast: "Generate a video first",
    icon: "play",
    upload: api.uploadStageVideo,
    gallery: api.stageVideoFromGallery,
    output: api.stageVideoFromOutput,
  },
  audio: {
    accept: "audio/flac,audio/wav,audio/mpeg,audio/ogg,.flac,.wav,.mp3,.ogg",
    drop: "Drop a song or click to pick one",
    noLast: "Generate a song first",
    icon: "wave",
    upload: api.uploadStageAudio,
    gallery: api.stageAudioFromGallery,
    output: api.stageAudioFromOutput,
  },
} as const;

export function MediaParam({ binding, label }: { binding: Binding; label?: string }) {
  const [value, setValue] = useValue<unknown>(binding.id);
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const replaceInput = useRef<HTMLInputElement>(null);
  const kind = binding.type === "video" || binding.type === "audio" ? binding.type : "image";
  const video = kind === "video";
  const k = KINDS[kind];
  const lastImage = useLastOutput();
  const lastMedia = useLastMedia(kind === "audio" ? "audio" : "video");
  const last = kind === "image" ? lastImage : lastMedia;
  const file = typeof value === "string" ? value : "";
  const ours = isStageFile(file);
  // A picture's size from the loaded image; a video's from the server (it knows its frame rate).
  const [picture, setPicture] = useState<{ w: number; h: number; file: string } | null>(null);
  const info = useStageVideoInfo(video ? file : "").data;
  const size = video
    ? info &&
      `${info.width} × ${info.height} · ${info.fps ? `${Math.round(info.fps)} fps · ` : ""}${info.duration?.toFixed(1) ?? "?"} s`
    : picture?.file === file && `${picture.w} × ${picture.h}`;

  const add = async (work: () => Promise<{ file: string }>) => {
    setBusy(true);
    try {
      setValue((await work()).file);
    } catch (e) {
      toast(message(e), "error");
    } finally {
      setBusy(false);
    }
  };
  const upload = (f: File) => void add(() => k.upload(f, f.name));

  return (
    <Field label={label ?? binding.label}>
      <div className="flex flex-col gap-2">
        {file ? (
          <div className="flex gap-3 max-sm:flex-col">
            <div className="relative h-28 w-40 shrink-0 overflow-hidden rounded-md border border-line bg-sunken max-sm:w-full">
              {!ours ? (
                <span className="absolute inset-0 grid place-items-center p-2 text-center text-2xs text-fg-3">
                  In ComfyUI's input folder
                </span>
              ) : kind === "audio" ? (
                // biome-ignore lint/a11y/useMediaCaption: songs have no captions
                <audio
                  src={stageImageUrl(file)}
                  controls
                  preload="metadata"
                  className="absolute inset-x-2 top-1/2 w-[calc(100%-1rem)] -translate-y-1/2"
                />
              ) : video ? (
                <video
                  src={stageImageUrl(file)}
                  muted
                  loop
                  playsInline
                  preload="metadata"
                  onPointerEnter={(e) => void e.currentTarget.play().catch(() => {})}
                  onPointerLeave={(e) => e.currentTarget.pause()}
                  className="absolute inset-0 h-full w-full object-contain"
                />
              ) : (
                <img
                  src={stageImageUrl(file)}
                  alt={binding.label}
                  onLoad={(e) => {
                    const i = e.currentTarget;
                    setPicture({ w: i.naturalWidth, h: i.naturalHeight, file });
                  }}
                  className="absolute inset-0 h-full w-full object-contain"
                />
              )}
            </div>
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <span className="truncate font-mono text-2xs text-fg-3" title={file}>
                {file}
              </span>
              {size ? <span className="font-mono text-2xs text-fg-2 tabular">{size}</span> : null}
              <div className="flex flex-wrap gap-1.5">
                <Button
                  size="sm"
                  variant="ghost"
                  icon="upload"
                  disabled={busy}
                  onClick={() => replaceInput.current?.click()}
                >
                  Replace
                </Button>
                <Button size="sm" variant="ghost" icon="x" onClick={() => setValue("")}>
                  Remove
                </Button>
              </div>
            </div>
          </div>
        ) : (
          <DropZone iconOnly busy={busy} accept={k.accept} title={k.drop} onFile={upload} />
        )}
        <input
          ref={replaceInput}
          type="file"
          accept={k.accept}
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) upload(f);
          }}
        />
        <div className="flex gap-1.5">
          <Button
            size="sm"
            icon="gallery"
            className="flex-1"
            disabled={busy}
            onClick={() => setPicking(true)}
          >
            From gallery
          </Button>
          <Button
            size="sm"
            icon={k.icon}
            className="flex-1"
            disabled={busy || !last}
            title={last ? undefined : k.noLast}
            onClick={() => last && void add(() => k.output(last))}
          >
            Last output
          </Button>
        </div>
        <GalleryPicker
          open={picking}
          onOpenChange={setPicking}
          media={kind}
          onPick={(id) => {
            setPicking(false);
            void add(() => k.gallery(id));
          }}
        />
      </div>
    </Field>
  );
}
