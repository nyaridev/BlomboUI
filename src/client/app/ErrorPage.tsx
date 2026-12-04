/**
 * What a page shows when something in it throws (the router's `defaultErrorComponent`): what went
 * wrong, the error to copy, and Reload. In dev, a module left stale by an edit (Vite's hot reload)
 * lands here too, and Reload fixes it.
 */
import { Button, CopyButton } from "@client/ui";

/** The error as text: its message, then where it was thrown when the browser says. */
function errorText(error: unknown): { message: string; full: string } {
  const message = error instanceof Error ? error.message || error.name : String(error);
  const stack = error instanceof Error ? (error.stack ?? "") : "";
  return { message, full: stack.includes(message) ? stack : `${message}\n${stack}`.trim() };
}

export function ErrorPage({ error }: { error: unknown }) {
  const { message, full } = errorText(error);
  return (
    <div className="grid h-full place-items-center overflow-auto bg-bg p-8">
      <div className="flex w-full max-w-xl flex-col items-center gap-4 text-center">
        <h1 className="text-lg font-semibold text-balance text-fg">Something went wrong</h1>
        <div className="relative w-full rounded-lg border border-red/30 bg-red/8">
          <pre className="max-h-64 overflow-auto px-3 py-2.5 pr-10 text-left font-mono text-xs break-words whitespace-pre-wrap text-fg-2">
            {message}
          </pre>
          <span className="absolute top-1.5 right-1.5">
            <CopyButton text={full} label="Copy error" />
          </span>
        </div>
        <Button variant="primary" icon="refresh" onClick={() => window.location.reload()}>
          Reload
        </Button>
      </div>
    </div>
  );
}
