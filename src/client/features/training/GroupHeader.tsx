/**
 * A group's header in the Training tab's side lists (datasets, jobs): a chevron, a folder and the
 * name, a click folds the group away or opens it again. `actions` sit on the right (the dataset
 * groups' menu). Which groups are folded lives in the tab's UI state (`collapsed`).
 */
import { Icon } from "@client/icons/Icon";
import { cn } from "@client/lib/cn";
import type { ReactNode } from "react";

export function GroupHeader({
  name,
  open,
  onToggle,
  actions,
}: {
  name: string;
  open: boolean;
  onToggle: () => void;
  actions?: ReactNode;
}) {
  return (
    <div className="flex h-7 items-center gap-1 pr-0.5">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="focus-ring flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-md pl-1 text-left text-fg-4 hover:text-fg-2"
      >
        <Icon
          name="chevron-down"
          size={12}
          className={cn("shrink-0 transition-transform", !open && "-rotate-90")}
        />
        <Icon name={open ? "folder-open" : "folder"} size={13} className="shrink-0" />
        <span className="label-caps min-w-0 flex-1 truncate">{name}</span>
      </button>
      {actions}
    </div>
  );
}
