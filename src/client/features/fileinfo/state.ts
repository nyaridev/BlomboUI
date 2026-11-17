/**
 * What File Info shows: a file Blombo already knows (a gallery image or a local model), picked
 * from another view, or a file you dropped, pasted or picked. Kept here, not in the view, so it's
 * still there when you come back from another tab (the view unmounts). Setting one clears the other.
 * A dropped file's preview address lives here too: made once, revoked only when the file goes,
 * so the view coming back (or React's dev double mount) never shows a revoked one.
 * A gallery image's or model's id means nothing in another profile, so a switch clears the target.
 */
import { onProfileSwitch } from "@client/lib/session";
import { create } from "zustand";

export type FileInfoTarget =
  | { type: "gallery"; id: number; name: string }
  | { type: "model"; id: string; name: string };

interface FileInfoState {
  target: FileInfoTarget | null;
  dropped: File | null;
  /** An object URL for `dropped` when it's an image, a video or audio. */
  preview: string | null;
  set: (target: FileInfoTarget | null) => void;
  drop: (file: File | null) => void;
}

export const useFileInfoTarget = create<FileInfoState>((set, get) => {
  const replace = (target: FileInfoTarget | null, dropped: File | null) => {
    const old = get().preview;
    if (old) URL.revokeObjectURL(old);
    const preview =
      dropped && /^(image|video|audio)\//.test(dropped.type) ? URL.createObjectURL(dropped) : null;
    set({ target, dropped, preview });
  };
  return {
    target: null,
    dropped: null,
    preview: null,
    set: (target) => replace(target, null),
    drop: (file) => replace(null, file),
  };
});

onProfileSwitch(() => {
  if (useFileInfoTarget.getState().target) useFileInfoTarget.getState().set(null);
});
