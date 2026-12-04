/**
 * The Design Lab's error page (app/ErrorPage.tsx), framed, with a sample error thrown here so it
 * has a stack. Kept out of DesignLab.tsx, which is long.
 */
import { ErrorPage } from "@client/app/ErrorPage";

const SAMPLE = (() => {
  try {
    throw new SyntaxError(
      "The requested module '/features/training/DatasetPanel.tsx' does not provide an export named 'DatasetPanel'",
    );
  } catch (e) {
    return e;
  }
})();

export function ErrorLab() {
  return (
    <div className="h-[28rem] w-full overflow-hidden rounded-lg border border-line">
      <ErrorPage error={SAMPLE} />
    </div>
  );
}
