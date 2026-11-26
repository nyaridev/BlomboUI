/**
 * An API key the profile keeps for a site (Civitai, Hugging Face): who it belongs to, a form to
 * check and save one, and Replace / Remove. The key goes to the server once and never comes
 * back; the server answers whether one is set, its last four characters and the user name.
 */
import { Icon, type IconName } from "@client/icons/Icon";
import { Badge, Button, TextField, toast } from "@client/ui";
import { type ReactNode, useState } from "react";

interface KeyAccount {
  keySet: boolean;
  keyHint: string | null;
  username: string | null;
}

export function ApiKeyAccount<A extends KeyAccount>({
  title,
  icon,
  account,
  idle,
  label,
  help,
  save,
  remove,
  onChange,
}: {
  /** "Civitai account". */
  title: string;
  icon: IconName;
  account: A | undefined;
  /** What it says without a key. */
  idle: string;
  /** The key field's name: "Civitai API key". */
  label: string;
  /** Where to make a key, under the field. */
  help: ReactNode;
  save: (key: string, check: boolean) => Promise<A>;
  remove: () => Promise<A>;
  /** The server's answer after a save or removal (put it in the query cache). */
  onChange: (next: A) => void;
}) {
  const [key, setKey] = useState("");
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const a = account;
  const done = (next: A) => {
    onChange(next);
    setKey("");
    setEditing(false);
    setError(null);
  };
  const submit = async (check: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const next = await save(key.trim(), check);
      done(next);
      toast(next.username ? `Connected as ${next.username}` : "Key saved", "success");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-3">
        <span className="grid h-10 w-10 place-items-center rounded-lg bg-field text-accent-ink">
          <Icon name={icon} size={20} />
        </span>
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="text-sm font-semibold text-fg">{title}</span>
          <span className="text-xs text-fg-3">
            {a?.keySet
              ? a.username
                ? `Connected as ${a.username} · key ending in ${a.keyHint}`
                : `Key ending in ${a.keyHint} saved (not checked)`
              : idle}
          </span>
        </div>
        {a?.keySet ? (
          <Badge tone="success">
            <Icon name="check" size={11} /> Key saved
          </Badge>
        ) : null}
      </div>
      {!a?.keySet || editing ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void submit(true);
          }}
        >
          <div className="flex gap-2 max-lg:flex-wrap">
            <TextField
              type="password"
              autoComplete="off"
              spellCheck={false}
              mono
              icon="lock"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              placeholder={`Paste your ${label}`}
              className="flex-1 max-lg:basis-full"
              invalid={Boolean(error)}
              aria-label={label}
            />
            <Button type="submit" variant="primary" loading={busy} disabled={key.trim().length < 8}>
              Check and save
            </Button>
            {editing ? (
              <Button variant="ghost" onClick={() => setEditing(false)}>
                Cancel
              </Button>
            ) : null}
          </div>
          {error ? (
            <div className="flex flex-wrap items-center gap-2 text-xs text-danger">
              <Icon name="errors" size={13} />
              {error}
              {/Can't reach|took too long/.test(error) ? (
                <Button size="sm" variant="ghost" onClick={() => void submit(false)}>
                  Save without checking
                </Button>
              ) : null}
            </div>
          ) : (
            <span className="text-xs text-fg-3">{help}</span>
          )}
        </form>
      ) : (
        <div className="flex gap-1.5">
          <Button size="sm" icon="edit" onClick={() => setEditing(true)}>
            Replace key
          </Button>
          <Button
            size="sm"
            variant="ghost"
            icon="trash"
            onClick={() =>
              void remove()
                .then((next) => {
                  done(next);
                  toast("Key removed", "success");
                })
                .catch((e: Error) => toast(e.message, "error"))
            }
          >
            Remove key
          </Button>
        </div>
      )}
    </div>
  );
}
