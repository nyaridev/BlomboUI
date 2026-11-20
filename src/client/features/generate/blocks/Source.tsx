/**
 * The first pass's mode (the `source` stage): Text to image starts from an empty latent; Image to
 * image from a picture, framed to the workflow's size (crop, fit or stretch, zoom and position:
 * `ImageFramer`, shared/workflow/frame.ts) at a denoise; Inpaint also takes a
 * painted mask, so only that part is redrawn. The image comes from a file, the gallery or the
 * last output, and is kept in the profile like a ControlNet image. Sits at the top of the First
 * pass card (a layout feature, `source`). The mode is picked only from that card's tab menu
 * (ParamsColumn), so the block has no dropdown of its own.
 * Video workflows start from text, a first frame, or a first and a last frame instead, or
 * continue a video (its last frames start the new part, and the result is the whole video); the
 * modes listed are the ones the workflow has a package for (`WorkflowDetail.sourceModes`).
 */
import { pauseShortcuts } from "@client/app/useShortcuts";
import { api, stageImageUrl } from "@client/lib/api";
import { qk, queryClient, useSettings, useUpdateSettings } from "@client/lib/queries";
import { useSession } from "@client/lib/session";
import {
  Button,
  Dialog,
  DropZone,
  IconButton,
  ImageFramer,
  MaskPainter,
  type MaskPainterHandle,
  Segmented,
  type SegmentOption,
  Slider,
  toast,
  ZOOM_MAX,
} from "@client/ui";
import { CANVAS_FILL_CSS, type SourceFrame, type SourceResize } from "@shared/workflow/frame";
import type { WorkflowDetail } from "@shared/workflow/manifest";
import type { SourceMode, StageImage, StageVideo } from "@shared/workflow/stages";
import { useEffect, useRef, useState } from "react";
import { useStage, useValues } from "../state";
import { useRoleBinding } from "../workflow";
import { StageNotices, useStageStatus } from "./stages/common";
import { GalleryPicker, useLastOutput, useLastVideo } from "./stages/images";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

const VIDEO_MODES: SourceMode[] = ["first", "firstLast", "extend"];

const RESIZE_OPTIONS: SegmentOption<SourceResize>[] = [
  { value: "crop", label: "Crop", title: "Fill the size; what sticks out is cut off" },
  { value: "fit", label: "Fit", title: "All of it inside the size, gray around it" },
  { value: "stretch", label: "Stretch", title: "Stretched to the size" },
];

/** The same fit, centered at 1×: a new picture starts like this. */
const centered = (frame: SourceFrame): SourceFrame => ({ ...frame, zoom: 1, x: 0, y: 0 });
const isCentered = (f: SourceFrame) => f.zoom === 1 && f.x === 0 && f.y === 0;

export function SourceBlock() {
  const [s, set] = useStage("source");
  const status = useStageStatus("source");
  // A missing image is said by the toast when Generate is pressed; the card doesn't repeat it.
  const notices = status && {
    ...status,
    problems: status.problems.filter((p) => p.code !== "no_image"),
  };
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const [painting, setPainting] = useState(false);
  const replaceInput = useRef<HTMLInputElement>(null);
  const last = useLastOutput();
  const width = useRoleBinding("latent.width");
  const height = useRoleBinding("latent.height");
  const w = useValues((st) => (width ? Number(st.values[width.id]) : Number.NaN));
  const h = useValues((st) => (height ? Number(st.values[height.id]) : Number.NaN));
  const setValue = useValues((st) => st.setValue);
  const on = s.mode !== "txt2img";
  const inpaint = s.mode === "inpaint";
  const video = VIDEO_MODES.includes(s.mode);

  const add = async (work: () => Promise<StageImage>) => {
    setBusy(true);
    try {
      const image = await work();
      // A new picture needs a new mask, and starts centered.
      const same = image.file === s.image?.file;
      set({ image, mask: same ? s.mask : null, frame: same ? s.frame : centered(s.frame) });
    } catch (e) {
      toast(message(e), "error");
    } finally {
      setBusy(false);
    }
  };

  const matchImageSize = () => {
    if (!s.image || !width || !height) return;
    const step = width.step ?? 8;
    const snap = (n: number, min = 64, max = 8192) =>
      Math.min(max, Math.max(min, Math.round(n / step) * step));
    setValue(width.id, snap(s.image.width, width.min, width.max));
    setValue(height.id, snap(s.image.height, height.min, height.max));
  };

  const sized = Number.isFinite(w) && Number.isFinite(h);
  const sameSize =
    s.image && sized && Math.abs(s.image.width - w) < 8 && Math.abs(s.image.height - h) < 8;

  return (
    <div className="flex flex-col gap-3">
      {on && video ? (
        <>
          <StageNotices status={notices} />
          {s.mode === "extend" ? (
            <VideoWell video={s.video} onChange={(video) => set({ video })} />
          ) : (
            <FrameWell
              title="First frame"
              image={s.image}
              sized={sized ? `${w}×${h}` : null}
              onChange={(image) => set({ image })}
            />
          )}
          {s.mode === "firstLast" ? (
            <FrameWell
              title="Last frame"
              image={s.last}
              sized={sized ? `${w}×${h}` : null}
              onChange={(last) => set({ last })}
            />
          ) : null}
        </>
      ) : on ? (
        // What Image to image or Inpaint adds to the first pass, in its own raised panel so it reads
        // apart from the first pass's settings.
        <section className="flex flex-col gap-3 rounded-lg border border-line bg-surface-2 p-3">
          {s.image ? (
            // Where the picture comes from, as icons: the picker's own buttons need no room here.
            <div className="-mt-1 -mr-1 flex justify-end gap-0.5">
              <IconButton
                icon="gallery"
                label="Pick one from the gallery"
                size="sm"
                disabled={busy}
                onClick={() => setPicking(true)}
              />
              <IconButton
                icon="image"
                label={last ? "Use the last output" : "No output yet"}
                size="sm"
                disabled={busy || !last}
                onClick={() => last && void add(() => api.stageImageFromOutput(last))}
              />
              <IconButton
                icon="upload"
                label="Replace it with a file"
                size="sm"
                disabled={busy}
                onClick={() => replaceInput.current?.click()}
              />
              <IconButton
                icon="x"
                label="Remove the image"
                size="sm"
                onClick={() => set({ image: null, mask: null, frame: centered(s.frame) })}
              />
            </div>
          ) : null}
          <StageNotices status={notices} />
          {s.image ? (
            <>
              <ImageFramer
                src={stageImageUrl(s.image.file)}
                alt={s.image.label}
                image={s.image}
                canvas={sized ? { width: w, height: h } : s.image}
                frame={sized ? s.frame : centered(s.frame)}
                onChange={(frame) => set({ frame })}
                fill={CANVAS_FILL_CSS}
                maxHeight={375}
                overlay={
                  inpaint && s.mask ? (
                    <span
                      aria-hidden
                      className="absolute inset-0 bg-accent opacity-55"
                      style={{
                        maskImage: `url(${stageImageUrl(s.mask.file)})`,
                        maskMode: "luminance",
                        maskSize: "100% 100%",
                      }}
                    />
                  ) : null
                }
              />
              <div className="flex items-center gap-2">
                <span
                  className="min-w-0 flex-1 truncate font-mono text-2xs text-fg-3"
                  title={s.image.label}
                >
                  {s.image.label} · {s.image.width}×{s.image.height}
                </span>
                {sized && !sameSize && width && height ? (
                  <Button size="sm" variant="ghost" icon="aspect-ratio" onClick={matchImageSize}>
                    Use its size
                  </Button>
                ) : null}
                {inpaint ? (
                  <Button
                    size="sm"
                    variant={s.mask ? "secondary" : "primary"}
                    icon="edit"
                    onClick={() => setPainting(true)}
                  >
                    {s.mask ? "Edit mask" : "Paint mask"}
                  </Button>
                ) : null}
              </div>
              {sized ? (
                <div className="flex items-center gap-2">
                  <Segmented
                    size="sm"
                    full
                    label="How the image fits the size"
                    value={s.frame.resize}
                    onChange={(resize) => set({ frame: { ...s.frame, resize } })}
                    options={RESIZE_OPTIONS}
                    className="flex-1"
                  />
                  <IconButton
                    icon="refresh"
                    label="Center it at 1×"
                    size="sm"
                    disabled={isCentered(s.frame)}
                    onClick={() => set({ frame: centered(s.frame) })}
                  />
                </div>
              ) : null}
            </>
          ) : (
            <>
              <DropZone
                iconOnly
                busy={busy}
                accept="image/png,image/jpeg,image/webp"
                title="Drop an image or click to pick one"
                onFile={(f) => void add(() => api.uploadStageImage(f, f.name))}
              />
              <div className="grid grid-cols-2 gap-1.5">
                <Button size="sm" icon="gallery" disabled={busy} onClick={() => setPicking(true)}>
                  From gallery
                </Button>
                <Button
                  size="sm"
                  icon="image"
                  disabled={busy || !last}
                  title={last ? undefined : "Generate something first"}
                  onClick={() => last && void add(() => api.stageImageFromOutput(last))}
                >
                  Last output
                </Button>
              </div>
            </>
          )}
          <input
            ref={replaceInput}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void add(() => api.uploadStageImage(f, f.name));
            }}
          />
          <div className="grid grid-cols-2 gap-3">
            {s.image && sized ? (
              <Slider
                label="Zoom"
                value={s.frame.zoom}
                onChange={(zoom) => set({ frame: { ...s.frame, zoom } })}
                min={1}
                max={ZOOM_MAX}
                step={0.05}
                unit="×"
                defaultValue={1}
                disabled={s.frame.resize === "stretch"}
              />
            ) : null}
            <Slider
              label="Denoise"
              value={s.denoise}
              onChange={(denoise) => set({ denoise })}
              min={0.01}
              max={1}
              step={0.01}
              defaultValue={0.75}
              className={s.image && sized ? undefined : "col-span-2"}
            />
          </div>
          {inpaint ? (
            <div className="grid grid-cols-2 gap-3">
              <Slider
                label="Grow mask"
                value={s.grow}
                onChange={(grow) => set({ grow })}
                min={0}
                max={128}
                unit="px"
                defaultValue={6}
              />
              <Slider
                label="Soften edge"
                value={s.blur}
                onChange={(blur) => set({ blur })}
                min={0}
                max={31}
                unit="px"
                defaultValue={4}
              />
            </div>
          ) : null}
          <GalleryPicker
            open={picking}
            onOpenChange={setPicking}
            onPick={(id) => {
              setPicking(false);
              void add(() => api.stageImageFromGallery(id));
            }}
          />
          {s.image ? (
            <MaskDialog
              open={painting}
              onOpenChange={setPainting}
              image={s.image}
              mask={s.mask}
              onSave={(mask) => set({ mask })}
            />
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

/** One frame of a video mode: a picture from a file, the gallery or the last output. */
function FrameWell({
  title,
  image,
  sized,
  onChange,
}: {
  title: string;
  image: StageImage | null;
  /** The workflow's size ("1280×704"), which the frame is fitted to. */
  sized: string | null;
  onChange: (image: StageImage | null) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const replaceInput = useRef<HTMLInputElement>(null);
  const last = useLastOutput();
  const add = async (work: () => Promise<StageImage>) => {
    setBusy(true);
    try {
      onChange(await work());
    } catch (e) {
      toast(message(e), "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-2">
      <span className="label-caps">{title}</span>
      {image ? (
        <div className="flex gap-3 max-sm:flex-col">
          <div className="relative h-28 w-40 shrink-0 overflow-hidden rounded-md border border-line bg-sunken max-sm:w-full">
            <img
              src={stageImageUrl(image.file)}
              alt={image.label}
              className="absolute inset-0 h-full w-full object-contain"
            />
          </div>
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <span className="truncate font-mono text-2xs text-fg-3" title={image.label}>
              {image.label} · {image.width}×{image.height}
            </span>
            {sized ? (
              <span className="text-xs text-fg-3">Fitted to {sized} (cropped to fill).</span>
            ) : null}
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
              <Button size="sm" variant="ghost" icon="x" onClick={() => onChange(null)}>
                Remove
              </Button>
            </div>
          </div>
        </div>
      ) : (
        <DropZone
          iconOnly
          busy={busy}
          accept="image/png,image/jpeg,image/webp"
          title="Drop an image or click to pick one"
          onFile={(f) => void add(() => api.uploadStageImage(f, f.name))}
        />
      )}
      <input
        ref={replaceInput}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) void add(() => api.uploadStageImage(f, f.name));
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
          icon="image"
          className="flex-1"
          disabled={busy || !last}
          title={last ? undefined : "Generate something first"}
          onClick={() => last && void add(() => api.stageImageFromOutput(last))}
        >
          Last output
        </Button>
      </div>
      <GalleryPicker
        open={picking}
        onOpenChange={setPicking}
        onPick={(id) => {
          setPicking(false);
          void add(() => api.stageImageFromGallery(id));
        }}
      />
    </div>
  );
}

/** Continue a video: the video so far, from a file, the gallery or the last output. */
function VideoWell({
  video,
  onChange,
}: {
  video: StageVideo | null;
  onChange: (video: StageVideo | null) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const replaceInput = useRef<HTMLInputElement>(null);
  const last = useLastVideo();
  const add = async (work: () => Promise<StageVideo>) => {
    setBusy(true);
    try {
      onChange(await work());
    } catch (e) {
      toast(message(e), "error");
    } finally {
      setBusy(false);
    }
  };
  const upload = (f: File) => void add(() => api.uploadStageVideo(f, f.name));
  return (
    <div className="flex flex-col gap-2">
      <span className="label-caps">Video so far</span>
      {video ? (
        <div className="flex gap-3 max-sm:flex-col">
          <div className="relative h-28 w-40 shrink-0 overflow-hidden rounded-md border border-line bg-sunken max-sm:w-full">
            <video
              src={stageImageUrl(video.file)}
              muted
              loop
              playsInline
              preload="metadata"
              onPointerEnter={(e) => void e.currentTarget.play().catch(() => {})}
              onPointerLeave={(e) => e.currentTarget.pause()}
              className="absolute inset-0 h-full w-full object-contain"
            />
          </div>
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <span className="truncate font-mono text-2xs text-fg-3" title={video.label}>
              {video.label}
              {video.width ? ` · ${video.width}×${video.height}` : ""}
              {video.duration ? ` · ${Math.round(video.duration * 10) / 10} s` : ""}
            </span>
            <span className="text-xs text-fg-3">
              The new part starts from its last frames; the result is the whole video.
            </span>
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
              <Button size="sm" variant="ghost" icon="x" onClick={() => onChange(null)}>
                Remove
              </Button>
            </div>
          </div>
        </div>
      ) : (
        <DropZone
          iconOnly
          busy={busy}
          accept="video/mp4"
          title="Drop a video or click to pick one"
          onFile={upload}
        />
      )}
      <input
        ref={replaceInput}
        type="file"
        accept="video/mp4"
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
          icon="play"
          className="flex-1"
          disabled={busy || !last}
          title={last ? undefined : "Generate a video first"}
          onClick={() => last && void add(() => api.stageVideoFromOutput(last))}
        >
          Last output
        </Button>
      </div>
      <GalleryPicker
        open={picking}
        onOpenChange={setPicking}
        media="video"
        onPick={(id) => {
          setPicking(false);
          void add(() => api.stageVideoFromGallery(id));
        }}
      />
    </div>
  );
}

function MaskDialog({
  open,
  onOpenChange,
  image,
  mask,
  onSave,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  image: StageImage;
  mask: StageImage | null;
  onSave: (mask: StageImage | null) => void;
}) {
  const painter = useRef<MaskPainterHandle>(null);
  const [saving, setSaving] = useState(false);
  const display = useSettings().data?.generate.mask;
  const updateSettings = useUpdateSettings();
  // The painter's keys ([ ] X Ctrl+Z) win over the app's while it's open.
  useEffect(() => (open ? pauseShortcuts() : undefined), [open]);
  const save = async () => {
    const p = painter.current;
    if (!p) return;
    setSaving(true);
    try {
      if (p.isEmpty()) onSave(null);
      else {
        const blob = await p.toBlob();
        if (!blob) throw new Error("Couldn't read the mask. Try again.");
        onSave(await api.uploadStageImage(blob, `${image.label.replace(/\.[^.]+$/, "")}-mask.png`));
      }
      onOpenChange(false);
    } catch (e) {
      toast(message(e), "error");
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Mask"
      width={1100}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant="primary" loading={saving} onClick={() => void save()}>
            Save
          </Button>
        </>
      }
    >
      <MaskPainter
        ref={painter}
        src={stageImageUrl(image.file)}
        width={image.width}
        height={image.height}
        initialMask={mask ? stageImageUrl(mask.file) : null}
        // The dialog's height less its title, toolbar and footer, so it never scrolls.
        maxHeight="calc(min(88vh, 900px) - 240px)"
        display={display}
        onDisplay={(mask) => updateSettings.mutate({ generate: { mask } })}
      />
    </Dialog>
  );
}

/**
 * "Start from this image" from the gallery: the first pass becomes Image to image (Inpaint stays
 * Inpaint, with a new mask to paint) and the image goes in. A video workflow takes it as its first
 * frame (First and last frame stays, keeping its last frame).
 */
/** The gallery viewer's Continue it: the open workflow's first pass continues this video. */
export async function sourceVideoFromGallery(galleryId: number): Promise<boolean> {
  const s = useValues.getState();
  if (!s.workflowId) {
    toast("Open Generate with a video workflow first.", "warning");
    return false;
  }
  const detail = queryClient.getQueryData<WorkflowDetail>(
    qk.workflow(useSession.getState().profileId, s.workflowId),
  );
  if (detail && !detail.sourceModes.includes("extend")) {
    toast(
      "The open workflow can't continue a video. Open Wan 2.2, LTX-2.3 or MiniMax H3 on Generate first.",
      "warning",
    );
    return false;
  }
  try {
    const video = await api.stageVideoFromGallery(galleryId);
    const now = useValues.getState();
    now.setStage("source", { ...now.stages.source, mode: "extend", video });
    toast("The next video continues it", "success");
    return true;
  } catch (e) {
    toast(message(e), "error");
    return false;
  }
}

export async function sourceImageFromGallery(galleryId: number): Promise<boolean> {
  if (!useValues.getState().workflowId) {
    toast("Open Generate with a workflow first.", "warning");
    return false;
  }
  try {
    const image = await api.stageImageFromGallery(galleryId);
    const s = useValues.getState();
    const source = s.stages.source;
    const detail = queryClient.getQueryData<WorkflowDetail>(
      qk.workflow(useSession.getState().profileId, s.workflowId),
    );
    const modes = detail?.sourceModes ?? [];
    const mode: SourceMode =
      detail?.media === "video"
        ? source.mode === "firstLast"
          ? "firstLast"
          : "first"
        : source.mode === "inpaint"
          ? "inpaint"
          : "img2img";
    if (detail && !modes.includes(mode)) {
      toast("This workflow can't start from an image.", "warning");
      return false;
    }
    s.setStage("source", { ...source, mode, image, mask: null, frame: centered(source.frame) });
    toast(
      mode === "inpaint"
        ? "Ready to inpaint: paint the mask"
        : mode === "img2img"
          ? "The first pass starts from it"
          : "The video starts from it",
      "success",
    );
    return true;
  } catch (e) {
    toast(message(e), "error");
    return false;
  }
}
