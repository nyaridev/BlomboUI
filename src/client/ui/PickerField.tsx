/**
 * A field that shows what's picked (its picture, name and path) and opens a picker on click:
 * the training form's model files, picked as cards. Empty, it shows the placeholder and a
 * kind icon instead of a picture.
 */
import { Icon, type IconName } from "@client/icons/Icon";
import { cn } from "@client/lib/cn";

export function PickerField({
  title,
  detail,
  thumb,
  placeholder,
  icon = "stack",
  onClick,
  id,
  className,
}: {
  /** The picked item's name; null shows the placeholder. */
  title: string | null;
  /** A second line under it (a path, in mono). */
  detail?: string | null;
  thumb?: string | null;
  placeholder: string;
  /** Shown instead of a picture. */
  icon?: IconName;
  onClick: () => void;
  id?: string;
  className?: string;
}) {
  return (
    <button
      type="button"
      id={id}
      onClick={onClick}
      className={cn(
        "flex min-w-0 items-center gap-3 rounded-md border border-line bg-field px-2 py-1.5 text-left transition-colors hover:border-line-strong focus-ring",
        className,
      )}
    >
      <span className="grid h-10 w-8 shrink-0 place-items-center overflow-hidden rounded-sm bg-sunken">
        {thumb ? (
          <img src={thumb} alt="" className="h-full w-full object-cover" />
        ) : (
          <Icon name={icon} size={14} className="text-fg-4" />
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span className={cn("block truncate text-sm", title === null && "text-fg-3")}>
          {title ?? placeholder}
        </span>
        {detail ? (
          <span className="block truncate font-mono text-2xs text-fg-3">{detail}</span>
        ) : null}
      </span>
      <Icon name="chevron-down" size={14} className="shrink-0 text-fg-3" />
    </button>
  );
}
