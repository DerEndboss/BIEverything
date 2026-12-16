import { useMemo, useState } from "react";
import { salesPlateData } from "../core/samples.js";

// A small instrument panel built from the real sales.csv sample: the same rows the "sales.csv" button analyses.
// Monthly revenue, the order count and the channel mix are summed from those rows, so it previews the dashboard
// without inventing anything. The bar that carries the finding (the month with one very large order) is the only
// accent mark; the rest is neutral context. Decorative for assistive technology: the sample button is the real control.
const W = 320;
const BASE = 214;
const TOP = 112;
const X0 = 16;
const STEP = 16.4;
const BAR_W = 11;
const DONUT = { x: 266, y: 164, r: 28 };
const CIRCUMFERENCE = 2 * Math.PI * DONUT.r;
const KPI_X = [16, 116, 216];

const int = (n) => Math.round(n).toLocaleString("en-US");

function barHeight(value, max) {
  return Math.max(2, (value / max) * (BASE - TOP));
}

function Tile({ x, i, label, value }) {
  return (
    <g className="plate-pop" style={{ "--i": 3 + i }}>
      <rect className="plate-card" x={x + 0.5} y="40.5" width="87" height="44" rx="2" />
      <text className="plate-label" x={x + 9} y="55">{label}</text>
      <text className="plate-value" x={x + 9} y="75">{value}</text>
    </g>
  );
}

function Bars({ data, active, onActive }) {
  const max = Math.max(...data.months.map((m) => m.revenue));
  return (
    <g onPointerLeave={() => onActive(-1)}>
      {data.months.map((m, i) => {
        const h = barHeight(m.revenue, max);
        const x = X0 + i * STEP;
        const hot = i === data.peak;
        return (
          <g key={m.label}>
            <rect
              className={hot ? "plate-bar plate-bar-accent" : "plate-bar"}
              data-active={active === i ? "true" : "false"}
              style={{ "--i": 4 + i }}
              x={x}
              y={BASE - h}
              width={BAR_W}
              height={h}
            />
            <rect className="plate-hit" x={x - 2.2} y={TOP - 6} width={STEP} height={BASE - TOP + 6} onPointerEnter={() => onActive(i)} />
            <text className="plate-tick" x={x + BAR_W / 2} y={BASE + 13}>{m.label.charAt(0)}</text>
          </g>
        );
      })}
    </g>
  );
}

function headline(data, active) {
  if (active < 0) return { left: "sales.csv", right: `${int(data.orders)} rows` };
  const m = data.months[active];
  return { left: `${m.label} ${data.year}`, right: `${int(m.revenue)} · ${m.orders} orders` };
}

export default function HeroPlate() {
  const data = useMemo(() => salesPlateData(), []);
  const [active, setActive] = useState(-1);
  const head = headline(data, active);
  const arc = CIRCUMFERENCE * data.topShare;
  return (
    <svg className="plate" viewBox={`0 0 ${W} 250`} aria-hidden="true" focusable="false">
      <rect className="plate-card" x="0.5" y="0.5" width="319" height="249" rx="3" />
      <rect className="plate-accent-fill plate-pop" style={{ "--i": 1 }} x="16" y="15" width="8" height="8" />
      <text className="plate-head plate-pop" style={{ "--i": 2 }} x="32" y="23">{head.left}</text>
      <text className="plate-head plate-head-end plate-pop" style={{ "--i": 2 }} x="304" y="23">{head.right}</text>
      <Tile x={KPI_X[0]} i={0} label="ORDERS" value={int(data.orders)} />
      <Tile x={KPI_X[1]} i={1} label="REVENUE" value={int(data.revenue)} />
      <Tile x={KPI_X[2]} i={2} label="PEAK" value={data.months[data.peak].label} />
      <path className="plate-axis" d={`M${X0} ${BASE + 0.5}h${STEP * 12 - 4}`} />
      <Bars data={data} active={active} onActive={setActive} />
      <circle className="plate-ring" cx={DONUT.x} cy={DONUT.y} r={DONUT.r} />
      <circle
        className="plate-arc plate-draw"
        style={{ "--i": 12, "--len": arc }}
        cx={DONUT.x}
        cy={DONUT.y}
        r={DONUT.r}
        transform={`rotate(-90 ${DONUT.x} ${DONUT.y})`}
      />
      <text className="plate-value plate-mid" x={DONUT.x} y={DONUT.y + 4}>{`${Math.round(data.topShare * 100)}%`}</text>
      <text className="plate-tick plate-mid" x={DONUT.x} y={DONUT.y + 46}>{data.topChannel}</text>
    </svg>
  );
}
