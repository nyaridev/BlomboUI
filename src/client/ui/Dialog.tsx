/**
 * Modal dialog: Floating UI focus trap + scroll lock, our surface and motion. Dialogs nest: one
 * opened from inside another (a confirmation over the workflows window) is a child in Floating
 * UI's tree, so Escape and clicks outside close only the top one, and clicks in the child never
 * count as outside the parent.
 */
import { Icon } from "@client/icons/Icon";
import { cn } from "@client/lib/cn";
import { exitFast, glide } from "@client/lib/motion";
import {
  FloatingFocusManager,
  FloatingNode,
  FloatingOverlay,
  FloatingPortal,
  FloatingTree,
  useDismiss,
  useFloating,
  useFloatingNodeId,
  useFloatingParentNodeId,
  useInteractions,
  useRole,
} from "@floating-ui/react";
import { AnimatePresence, motion, useIsPresent } from "motion/react";
import type { ReactNode } from "react";

interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title?: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  width?: number;
  /** No padding or scrolling of its own: the children fill the dialog (multi-pane layouts). */
  bare?: boolean;
  className?: string;
}

export function Dialog(props: DialogProps) {
  // The outermost dialog starts a tree; dialogs inside it join it as children.
  const parentId = useFloatingParentNodeId();
  if (parentId === null)
    return (
      <FloatingTree>
        <DialogNode {...props} />
      </FloatingTree>
    );
  return <DialogNode {...props} />;
}

function DialogNode({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  width = 520,
  bare,
  className,
}: DialogProps) {
  const nodeId = useFloatingNodeId();
  const { refs, context } = useFloating({ nodeId, open, onOpenChange });
  const { getFloatingProps } = useInteractions([
    // bubbles: false: a press outside a nested dialog closes only that one, like Escape.
    useDismiss(context, { outsidePressEvent: "mousedown", bubbles: false }),
    useRole(context, { role: "dialog" }),
  ]);
  return (
    <FloatingNode id={nodeId}>
      <FloatingPortal>
        <AnimatePresence>
          {open ? (
            <Layer>
              <motion.div
                className="absolute inset-0 bg-overlay"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.1 }}
              />
              <FloatingFocusManager context={context}>
                <motion.div
                  ref={refs.setFloating}
                  {...getFloatingProps()}
                  initial={{ opacity: 0, scale: 0.96, y: 8 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.98, transition: exitFast }}
                  transition={glide}
                  className={cn(
                    "relative flex max-h-[min(88vh,900px)] w-full flex-col overflow-hidden rounded-xl border border-line-strong bg-surface-2 shadow-pop",
                    className,
                  )}
                  style={{ maxWidth: width }}
                >
                  {title ? (
                    // The title's line is as tall as the close button (28 px), so they line up
                    // with or without a description.
                    <div className="flex items-start gap-3 border-b border-line py-2 pr-2.5 pl-5">
                      <div className="flex min-w-0 flex-1 flex-col py-1">
                        <h2 className="text-base leading-5 font-semibold text-fg">{title}</h2>
                        {description ? (
                          <p className="mt-0.5 text-sm text-fg-3">{description}</p>
                        ) : null}
                      </div>
                      <button
                        type="button"
                        aria-label="Close"
                        onClick={() => onOpenChange(false)}
                        className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-fg-3 hover:bg-field hover:text-fg focus-ring"
                      >
                        <Icon name="x" size={14} />
                      </button>
                    </div>
                  ) : null}
                  <div
                    className={cn(
                      "min-h-0 flex-1",
                      bare ? "flex flex-col" : "scroll-quiet overflow-auto px-5 py-4",
                    )}
                  >
                    {children}
                  </div>
                  {footer ? (
                    <div className="flex items-center justify-end gap-2 border-t border-line bg-surface px-5 py-3">
                      {footer}
                    </div>
                  ) : null}
                </motion.div>
              </FloatingFocusManager>
            </Layer>
          ) : null}
        </AnimatePresence>
      </FloatingPortal>
    </FloatingNode>
  );
}

/** The dimmed layer. While the dialog fades out it takes no clicks, so a quick next click lands. */
function Layer({ children }: { children: ReactNode }) {
  const present = useIsPresent();
  return (
    <FloatingOverlay
      lockScroll
      className={cn(
        "z-[300] grid place-items-center p-4 max-lg:p-2",
        !present && "pointer-events-none",
      )}
    >
      {children}
    </FloatingOverlay>
  );
}
