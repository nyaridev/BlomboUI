/**
 * What File Info shows: a file Blombo already knows (a gallery image or a local model), picked
 * from another view, or a file you dropped, pasted or picked. Kept here, not in the view, so it's
 * still there when you come back from another tab (the view unmounts). Setting one clears the other.
 * A gallery image's or model's id means nothing in another profile, so a switch clears the target.
 */
import { onProfileSwitch } from "@client/lib/session";
import { create } from "zustand";

export type FileInfoTarget =
  | { type: "gallery"; id: number; name: string }
  | { type: "model"; id: string; name: string };

export const useFileInfoTarget = create<{
  target: FileInfoTarget | null;
  dropped: File | null;
  set: (target: FileInfoTarget | null) => void;
  drop: (file: File | null) => void;
}>((set) => ({
  target: null,
  dropped: null,
  set: (target) => set({ target, dropped: null }),
  drop: (dropped) => set({ dropped, target: null }),
}));

onProfileSwitch(() => {
  if (useFileInfoTarget.getState().target) useFileInfoTarget.getState().set(null);
});
