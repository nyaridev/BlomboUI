/**
 * The Design Lab's charts: LineChart with a made-up learning curve (a falling, noisy loss and a
 * learning rate that warms up and decays), the smoothing slider and the log scale switch, as
 * the Training tab's Curves view uses them. Its own module: DesignLab.tsx is already long.
 */
import { rng } from "@client/lib/seeded";
import { LineChart, Slider, Switch } from "@client/ui";
import { useMemo, useState } from "react";

export function ChartLab() {
  const [smoothing, setSmoothing] = useState(0.6);
  const [log, setLog] = useState(false);
  const { loss, lr } = useMemo(() => {
    const random = rng(7);
    const loss: Array<[number, number]> = [];
    const lr: Array<[number, number]> = [];
    for (let step = 1; step <= 3000; step++) {
      loss.push([step, 0.04 + 0.12 * Math.exp(-step / 700) + (random() - 0.5) * 0.06]);
      lr.push([
        step,
        1e-4 * Math.min(1, step / 200) * (0.5 + 0.5 * Math.cos((Math.PI * step) / 3000)),
      ]);
    }
    return { loss, lr };
  }, []);
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-6">
        <Slider
          value={smoothing}
          onChange={setSmoothing}
          min={0}
          max={0.99}
          step={0.01}
          label="Smoothing"
          className="w-64"
        />
        <label className="flex cursor-pointer items-center gap-2 text-sm text-fg-2">
          <Switch checked={log} onCheckedChange={setLog} label="Log scale" />
          Log scale
        </label>
      </div>
      <div className="grid grid-cols-2 gap-5 max-lg:grid-cols-1">
        <div className="card p-4">
          <LineChart points={loss} title="Loss" smoothing={smoothing} log={log} />
        </div>
        <div className="card p-4">
          <LineChart points={lr} title="Learning rate" smoothing={0} log={log} />
        </div>
        <div className="card p-4">
          <LineChart points={[]} title="Empty (before the first step)" />
        </div>
      </div>
    </div>
  );
}
