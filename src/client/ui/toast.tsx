/**
 * Toasts: a tiny store + a stack in the bottom left corner (above the tab bar on narrow screens),
 * the newest at the bottom. `toast("Saved")` from anywhere; an action sits under the message, so a
 * long message keeps its width.
 */
import { Icon, type IconName } from "@client/icons/Icon";
import { cn } from "@client/lib/cn";
import { bouncy } from "@client/lib/motion";
import { AnimatePresence, motion } from "motion/react";
import { create } from "zustand";

type ToastTone = "info" | "success" | "warning" | "error";

interface ToastItem {
  id: number;
  message: string;
  tone: ToastTone;
  action?: { label: string; run: () => void };
}

interface ToastStore {
  items: ToastItem[];
  push: (t: Omit<ToastItem, "id">) => void;
  dismiss: (id: number) => void;
}

let nextId = 1;
const useToasts = create<ToastStore>((set, get) => ({
  items: [],
  push: (t) => {
    const id = nextId++;
    set({ items: [...get().items, { ...t, id }].slice(-4) });
    setTimeout(() => get().dismiss(id), t.tone === "error" ? 7000 : 3800);
  },
  dismiss: (id) => set({ items: get().items.filter((i) => i.id !== id) }),
}));

export function toast(message: string, tone: ToastTone = "info", action?: ToastItem["action"]) {
  useToasts.getState().push({ message, tone, action });
}

const toneIcon: Record<ToastTone, [IconName, string]> = {
  info: ["info", "text-info"],
  success: ["check-circle", "text-success"],
  warning: ["errors", "text-warning"],
  error: ["x-circle", "text-danger"],
};

export function Toaster() {
  const items = useToasts((s) => s.items);
  const dismiss = useToasts((s) => s.dismiss);
  return (
    <div
      className="pointer-events-none fixed bottom-4 left-4 z-[400] flex w-[380px] max-w-[calc(100vw-2rem)] flex-col items-start gap-2 max-lg:bottom-[72px]"
      aria-live="polite"
    >
      <AnimatePresence initial={false}>
        {items.map((t) => {
          const [icon, color] = toneIcon[t.tone];
          return (
            <motion.div
              key={t.id}
              layout
              initial={{ opacity: 0, x: -24, scale: 0.97 }}
              animate={{ opacity: 1, x: 0, scale: 1 }}
              exit={{ opacity: 0, x: -24, transition: { duration: 0.1 } }}
              transition={bouncy}
              className="pointer-events-auto flex w-full items-start gap-2.5 rounded-lg border border-line-strong bg-surface-3 py-2.5 pr-1.5 pl-3 shadow-pop"
            >
              <Icon name={icon} size={16} className={cn("mt-0.5 shrink-0", color)} />
              <div className="flex min-w-0 flex-1 flex-col items-start gap-1.5 py-px">
                {/* File names have no spaces to wrap at. */}
                <span className="text-sm leading-snug text-fg wrap-anywhere">{t.message}</span>
                {t.action ? (
                  <button
                    type="button"
                    onClick={() => {
                      t.action?.run();
                      dismiss(t.id);
                    }}
                    className="-ml-1.5 rounded-sm px-1.5 py-0.5 text-sm font-medium text-accent-ink focus-ring hover:bg-field"
                  >
                    {t.action.label}
                  </button>
                ) : null}
              </div>
              <button
                type="button"
                aria-label="Dismiss"
                onClick={() => dismiss(t.id)}
                className="grid h-6 w-6 shrink-0 place-items-center rounded-sm text-fg-3 focus-ring hover:bg-field hover:text-fg"
              >
                <Icon name="x" size={13} />
              </button>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}
