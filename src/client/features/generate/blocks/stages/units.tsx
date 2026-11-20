/**
 * Unit handling shared by ADetailer and ControlNet: tabs (drag to reorder, a checkbox to run, an
 * x to remove, which asks first), the active unit and its name, add and remove.
 */

import { moveItem } from "@client/lib/sortable";
import { Button, Dialog, InlineInput, type UnitTab, UnitTabs } from "@client/ui";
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
    move: (from: number, to: number) => onUnits(moveItem(units, from, to)),
    remove: (id: string) => {
      if (units.length <= 1) return;
      const rest = units.filter((u) => u.id !== id);
      onUnits(rest);
      if (active?.id === id) setActive(rest[0]?.id ?? null);
    },
  };
}

export function UnitBar<U extends Unit>({
  units,
  active,
  onActive,
  onAdd,
  onEnabled,
  onMove,
  onRemove,
  status,
  group,
}: {
  units: U[];
  active: U;
  onActive: (id: string) => void;
  onAdd: () => void;
  onEnabled: (id: string, enabled: boolean) => void;
  onMove: (from: number, to: number) => void;
  onRemove: (id: string) => void;
  status: StageStatus | undefined;
  group: string;
}) {
  const tabs: UnitTab[] = units.map((u) => ({
    id: u.id,
    name: u.name,
    enabled: u.enabled,
    // Only a unit that runs can stop the run (the stages pass no status while they're off).
    warning: u.enabled ? status?.problems.find((p) => p.unit === u.id)?.message : undefined,
  }));
  const [asking, setAsking] = useState<U | null>(null);
  return (
    <>
      <UnitTabs
        units={tabs}
        active={active.id}
        onActive={onActive}
        onAdd={onAdd}
        onEnabledChange={onEnabled}
        onMove={onMove}
        onRemove={(id) => setAsking(units.find((u) => u.id === id) ?? null)}
        layoutGroup={group}
      />
      <Dialog
        open={asking !== null}
        onOpenChange={(open) => !open && setAsking(null)}
        title={`Remove ${asking?.name ?? "this unit"}?`}
        width={400}
        footer={
          <>
            <Button variant="ghost" onClick={() => setAsking(null)}>
              Keep it
            </Button>
            <Button
              variant="danger"
              icon="trash"
              onClick={() => {
                if (asking) onRemove(asking.id);
                setAsking(null);
              }}
            >
              Remove
            </Button>
          </>
        }
      >
        <p className="text-sm text-fg-2">Its settings go with it. This can't be undone.</p>
      </Dialog>
    </>
  );
}

/** The active unit's name, on its own bar (on, off, order and remove are on its tab). */
export function UnitHeader<U extends Unit>({
  unit,
  onChange,
}: {
  unit: U;
  onChange: (patch: Partial<U>) => void;
}) {
  return (
    <div className="flex items-center rounded-lg border border-line bg-surface-2 py-1 pr-1 pl-1.5">
      <InlineInput
        value={unit.name}
        mono={false}
        maxLength={32}
        // A unit always keeps a name: typing over it works, clearing it doesn't.
        onChange={(e) => e.target.value.trim() && onChange({ name: e.target.value } as Partial<U>)}
        aria-label="Unit name"
        className="flex-1"
      />
    </div>
  );
}
