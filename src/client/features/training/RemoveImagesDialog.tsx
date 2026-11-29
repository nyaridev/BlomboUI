/**
 * Asks before removing several of a dataset's images at once (duplicates, small ones): moved to
 * Removed, where they can be put back, or deleted for good, with their captions either way.
 */
import { Button, Dialog } from "@client/ui";
import type { ReactNode } from "react";

export function RemoveImagesDialog({
  open,
  title,
  busy,
  onClose,
  onConfirm,
  children,
}: {
  open: boolean;
  title: string;
  /** Which choice is under way, or null. */
  busy: "move" | "delete" | null;
  onClose: () => void;
  /** `forever`: delete them for good, not into Removed. */
  onConfirm: (forever: boolean) => void;
  children: ReactNode;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && busy === null && onClose()}
      title={title}
      width={480}
      footer={
        <>
          <Button variant="ghost" disabled={busy !== null} onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="secondary"
            icon="trash"
            loading={busy === "move"}
            disabled={busy !== null}
            onClick={() => onConfirm(false)}
          >
            Move to Removed
          </Button>
          <Button
            variant="danger"
            icon="x"
            loading={busy === "delete"}
            disabled={busy !== null}
            onClick={() => onConfirm(true)}
          >
            Delete for good
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-2 text-sm text-fg-2">{children}</div>
    </Dialog>
  );
}
