/** Unit handling shared by ADetailer and ControlNet: tabs, the active unit, add and remove. */
import { Button, Dialog, IconButton, InlineInput, type UnitTab, UnitTabs } from "@client/ui";
import { newUnitId, type StageStatus } from "@shared/workflow/stages";
import { useState } from "react";

interface Unit {
  id: string;
  name: string;
  enabled: boolean;
}

export function useUnits<U extends Unit>(
  units: U[],
  onUnits: (units: U[]) => void,
  make: (id: string, name: string, from: U | undefined) => U,
) {
  const [activeId, setActive] = useState<string | null>(null);
  const active = units.find((u) => u.id === activeId) ?? units[0];
  return {
    active,
    setActive,
    update: (patch: Partial<U>) => {
      if (!active) return;
      onUnits(units.map((u) => (u.id === active.id ? { ...u, ...patch } : u)));
    },
    setEnabled: (id: string, enabled: boolean) =>
      onUnits(units.map((u) => (u.id === id ? { ...u, enabled } : u))),
    add: () => {
      const id = newUnitId(units.map((u) => u.id));
      const next = make(id, `Unit ${units.length + 1}`, active);
      onUnits([...units, next]);
      setActive(id);
    },
    remove: () => {
      if (!active || units.length <= 1) return;
      const rest = units.filter((u) => u.id !== active.id);
      onUnits(rest);
      setActive(rest[0]?.id ?? null);
    },
  };
}

export function UnitBar<U extends Unit>({
  units,
  active,
  onActive,
  onAdd,
  onEnabled,
  status,
  group,
}: {
  units: U[];
  active: U;
  onActive: (id: string) => void;
  onAdd: () => void;
  onEnabled: (id: string, enabled: boolean) => void;
  status: StageStatus | undefined;
  group: string;
}) {
  const tabs: UnitTab[] = units.map((u) => ({
    id: u.id,
    name: u.name,
    enabled: u.enabled,
    // Only a unit that runs can stop the run.
    warning: u.enabled ? status?.problems.find((p) => p.unit === u.id)?.message : undefined,
  }));
  return (
    <UnitTabs
      units={tabs}
      active={active.id}
      onActive={onActive}
      onAdd={onAdd}
      onEnabledChange={onEnabled}
      layoutGroup={group}
    />
  );
}

/** The active unit's name and remove, which asks first (its on/off is the checkbox on its tab). */
export function UnitHeader<U extends Unit>({
  unit,
  count,
  onChange,
  onRemove,
}: {
  unit: U;
  count: number;
  onChange: (patch: Partial<U>) => void;
  onRemove: () => void;
}) {
  const [asking, setAsking] = useState(false);
  return (
    <div className="flex items-center gap-2 rounded-lg border border-line bg-surface-2 py-1 pr-1 pl-1.5">
      <InlineInput
        value={unit.name}
        mono={false}
        maxLength={32}
        // A unit always keeps a name: typing over it works, clearing it doesn't.
        onChange={(e) => e.target.value.trim() && onChange({ name: e.target.value } as Partial<U>)}
        aria-label="Unit name"
        className="flex-1"
      />
      <IconButton
        icon="trash"
        label="Remove this unit"
        size="sm"
        disabled={count <= 1}
        onClick={() => setAsking(true)}
      />
      <Dialog
        open={asking}
        onOpenChange={setAsking}
        title={`Remove ${unit.name}?`}
        width={400}
        footer={
          <>
            <Button variant="ghost" onClick={() => setAsking(false)}>
              Keep it
            </Button>
            <Button
              variant="danger"
              icon="trash"
              onClick={() => {
                setAsking(false);
                onRemove();
              }}
            >
              Remove
            </Button>
          </>
        }
      >
        <p className="text-sm text-fg-2">Its settings go with it. This can't be undone.</p>
      </Dialog>
    </div>
  );
}
