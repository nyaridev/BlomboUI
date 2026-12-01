/**
 * The app frame for an open profile: header + views. Generate, Gallery and Models stay mounted
 * after the first visit (hidden when inactive) so switching back is instant and keeps their state
 * (Models: its tab, an open model page and every scroll position).
 */
import { startLive } from "@client/lib/live";
import { glide } from "@client/lib/motion";
import { startNotifications } from "@client/lib/notifications";
import { useProfile, useSettings } from "@client/lib/queries";
import { openProfileOnce } from "@client/lib/session";
import { toast } from "@client/ui";
import type { ViewId } from "@shared/constants";
import { useLocation, useNavigate, useParams } from "@tanstack/react-router";
import { AnimatePresence, motion } from "motion/react";
import { type ComponentType, lazy, type ReactNode, Suspense, useEffect, useState } from "react";
import { GalleryView } from "../features/gallery/GalleryView";
import { useBridgeToasts } from "../features/generate/bridge";
import { GenerateView } from "../features/generate/GenerateView";
import { CivitaiPagePrompt } from "../features/models/civitai/open";
import { ModelInfoDialog } from "../features/models/ModelInfoDialog";
import { RemoveModelDialog } from "../features/models/RemoveModelDialog";
import { ScopeFollower } from "../features/scopes/pick";
import { Header, MobileNav } from "./header/Header";
import { Palette } from "./Palette";
import { viewFromPath } from "./router";
import { useStartView } from "./startView";
import { useTheme } from "./theme";
import { useShortcuts } from "./useShortcuts";

const KEEP_ALIVE: ViewId[] = ["generate", "gallery", "models"];

// Views you don't open every session load after startup, when the window is idle, so startup
// only pays for Generate and Gallery and a first visit doesn't wait for (and pop in after) its code.
// Once preloaded, a view renders directly: `lazy` suspends on every first render, and React holds
// a revealed Suspense boundary back ~300 ms, which showed as an empty view that popped in late.
const preload: (() => Promise<unknown>)[] = [];
function lazyView(load: () => Promise<{ default: ComponentType }>) {
  let Loaded: ComponentType | null = null;
  const Lazy = lazy(load);
  preload.push(() => load().then((m) => (Loaded = m.default)));
  return function View() {
    // Picked once per mount: switching from Lazy to Loaded later would remount a kept view.
    const [Shown] = useState(() => Loaded ?? Lazy);
    return <Shown />;
  };
}

const ModelsView = lazyView(() =>
  import("../features/models/ModelsView").then((m) => ({ default: m.ModelsView })),
);
const FileInfoView = lazyView(() =>
  import("../features/fileinfo/FileInfoView").then((m) => ({ default: m.FileInfoView })),
);
const TrainingView = lazyView(() =>
  import("../features/training/TrainingView").then((m) => ({ default: m.TrainingView })),
);
const SettingsView = lazyView(() =>
  import("../features/settings/SettingsView").then((m) => ({ default: m.SettingsView })),
);
const HistoryView = lazyView(() =>
  import("../features/history/HistoryView").then((m) => ({ default: m.HistoryView })),
);
// Dev mode only (see router.tsx).
const DesignLab = import.meta.env.DEV
  ? lazy(() => import("../features/lab/DesignLab").then((m) => ({ default: m.DesignLab })))
  : () => null;
const SavedData = import.meta.env.DEV
  ? lazy(() => import("../features/storage/SavedData").then((m) => ({ default: m.SavedData })))
  : () => null;
const ErrorsView = lazyView(() =>
  import("../features/errors/ErrorsView").then((m) => ({ default: m.ErrorsView })),
);
const CompareView = lazyView(() =>
  import("../features/compare/CompareView").then((m) => ({ default: m.CompareView })),
);
const ScopesView = lazyView(() =>
  import("../features/scopes/ScopesView").then((m) => ({ default: m.ScopesView })),
);
const HelpView = lazyView(() =>
  import("../features/help/HelpView").then((m) => ({ default: m.HelpView })),
);

function renderView(view: ViewId): ReactNode {
  switch (view) {
    case "generate":
      return <GenerateView />;
    case "gallery":
      return <GalleryView />;
    case "models":
      return <ModelsView />;
    case "file-info":
      return <FileInfoView />;
    case "training":
      return <TrainingView />;
    case "settings":
      return <SettingsView />;
    case "history":
      return <HistoryView />;
    case "lab":
      return <DesignLab />;
    case "data":
      return <SavedData />;
    case "errors":
      return <ErrorsView />;
    case "scopes":
      return <ScopesView />;
    case "help":
      return <HelpView />;
    case "compare":
      return <CompareView />;
  }
}

export function Shell() {
  const { profileId } = useParams({ from: "/p/$profileId" });
  const pathname = useLocation({ select: (s) => s.pathname });
  const navigate = useNavigate();
  const view = viewFromPath(pathname);
  const profile = useProfile(profileId);
  const setTheme = useTheme((s) => s.set);
  const [visited, setVisited] = useState<Set<ViewId>>(() => new Set([view]));
  useBridgeToasts();
  useShortcuts();
  useStartView(profileId, view);

  useEffect(() => {
    startLive();
    startNotifications();
    const idle = requestIdleCallback(() => {
      for (const load of preload) load().catch(() => {});
    });
    return () => cancelIdleCallback(idle);
  }, []);

  useEffect(() => {
    openProfileOnce(profileId).catch(() => {
      toast("That profile doesn't exist anymore.", "warning");
      navigate({ to: "/" });
    });
  }, [profileId, navigate]);

  // Theme and accent follow the profile record, so Settings → Appearance applies everywhere.
  useEffect(() => {
    if (profile) setTheme({ theme: profile.theme, accent: profile.accent });
  }, [profile?.theme, profile?.accent, profile, setTheme]);

  // The UI font, motion and contrast come from the profile's settings.
  const appearance = useSettings().data?.appearance;
  useEffect(() => {
    if (appearance)
      setTheme({
        font: appearance.font,
        customFont: appearance.customFont,
        motion: appearance.motion,
        contrast: appearance.contrast,
      });
  }, [appearance, setTheme]);

  useEffect(() => {
    setVisited((v) => (v.has(view) ? v : new Set([...v, view])));
  }, [view]);

  return (
    <div className="flex h-full flex-col bg-bg">
      <motion.div
        initial={{ y: -14, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        transition={{ ...glide, delay: 0.05 }}
      >
        <Header profile={profile} profileId={profileId} view={view} />
      </motion.div>
      <main className="relative min-h-0 flex-1">
        {KEEP_ALIVE.map((v) =>
          visited.has(v) ? (
            <section key={v} hidden={view !== v} className="absolute inset-0" aria-label={v}>
              <Suspense fallback={null}>{renderView(v)}</Suspense>
            </section>
          ) : null,
        )}
        <AnimatePresence mode="wait" initial={false}>
          {KEEP_ALIVE.includes(view) ? null : (
            <motion.section
              key={view}
              className="absolute inset-0"
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, transition: { duration: 0.08 } }}
              transition={{ duration: 0.18 }}
              aria-label={view}
            >
              <Suspense fallback={null}>{renderView(view)}</Suspense>
            </motion.section>
          )}
        </AnimatePresence>
      </main>
      <MobileNav profileId={profileId} view={view} />
      <Palette />
      <ModelInfoDialog />
      <RemoveModelDialog />
      <ScopeFollower />
      <CivitaiPagePrompt />
    </div>
  );
}
