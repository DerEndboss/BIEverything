// Exact aggregates for tables larger than the row sample.
// Charts and group totals must not be scaled up from a sample (one huge row would count 2.4 times). So when the
// table outgrows the sample, we choose the date, measure and category columns from everything seen so far and from
// then on add every row to compact per-bucket and per-group sums. Nothing is guessed: the numbers are totals.
import { classify, reg, SHAPE } from "./values.js";
import { decideType, resolveDateOrder } from "./stats.js";
import { pickDate, pickDimension, rankMeasures } from "./charts.js";

const MAX_BUCKETS = 150000;
const MAX_GROUPS = 5000;
const MAX_MEASURES = 4;
const MAX_DIMS = 2;
const HOUR = 3600000;
const DAY = 86400000;

function lightColumn(acc, j, rows) {
  const dec = decideType(acc, acc.name);
  const light = {
    index: j,
    name: acc.name,
    type: dec.type,
    discrete: !!dec.discrete,
    missingShare: rows ? acc.missing / rows : 0,
    distinct: acc.distinct,
    nonNull: acc.n,
    unit: acc.unit,
    stats: null,
    dates: null,
  };
  if (dec.type === "integer" || dec.type === "decimal") {
    light.stats = { count: acc.numCount, min: acc.min, max: acc.max, mean: acc.mean, std: acc.std };
  } else if (dec.type === "date" && acc.dmax >= acc.dmin) {
    const order = resolveDateOrder(acc);
    light.dates = { min: acc.dmin, max: acc.dmax, n: acc.votes[SHAPE.DATE] };
    light.ambiguousOrder = acc.ambiguous > 0 && order.order !== "mdy";
  }
  return light;
}

/** Which columns deserve exact aggregates: the best date, the best few measures, the best categories. */
export function chooseTracked(accs, rows) {
  const cols = accs.map((acc, j) => lightColumn(acc, j, rows));
  const date = pickDate(cols);
  if (!date || date.ambiguousOrder) return null;
  const measures = rankMeasures(cols, MAX_MEASURES).map((c) => c.index);
  const dims = [];
  let exclude = null;
  for (let k = 0; k < MAX_DIMS; k++) {
    const d = pickDimension(cols, rows, exclude, dims);
    if (!d || d.type !== "categorical") break;
    dims.push(d.index);
    exclude = d;
  }
  return { dateIdx: date.index, measureIdxs: measures, dimIdxs: dims, hourly: date.dates.max - date.dates.min < 90 * DAY };
}

function newCell(m) {
  return new Float64Array(1 + 3 * m);
}

/** Per-bucket / per-group cell layout: [rows, count_i..., sum_i..., max_i...]. */
function addToCell(cell, m, nums) {
  cell[0]++;
  for (let i = 0; i < m; i++) {
    const v = nums[i];
    if (!Number.isFinite(v)) continue;
    cell[1 + i]++;
    cell[1 + m + i] += v;
    if (cell[1 + i] === 1 || v > cell[1 + 2 * m + i]) cell[1 + 2 * m + i] = v;
  }
}

export class ExactTracker {
  constructor(plan) {
    this.plan = plan;
    this.m = plan.measureIdxs.length;
    this.buckets = new Map();
    this.groups = plan.dimIdxs.map(() => new Map());
    this.nums = new Float64Array(this.m);
    this.rows = 0;
    this.bucketOverflow = false;
    this.groupOverflow = plan.dimIdxs.map(() => false);
  }

  /** `ms`: epoch ms or NaN; `nums[i]`: value of measure i or NaN; `labels[k]`: category label or null. */
  ingest(ms, nums, labels) {
    this.rows++;
    if (Number.isFinite(ms) && !this.bucketOverflow) this.addBucket(ms, nums);
    for (let k = 0; k < this.groups.length; k++) if (labels[k] !== null && !this.groupOverflow[k]) this.addGroup(k, labels[k], nums);
  }

  addBucket(ms, nums) {
    const key = this.plan.hourly ? Math.floor(ms / HOUR) * HOUR : Math.floor(ms / DAY) * DAY;
    let cell = this.buckets.get(key);
    if (!cell) {
      if (this.buckets.size >= MAX_BUCKETS) {
        this.bucketOverflow = true;
        return;
      }
      cell = newCell(this.m);
      this.buckets.set(key, cell);
    }
    addToCell(cell, this.m, nums);
  }

  addGroup(k, label, nums) {
    const map = this.groups[k];
    let cell = map.get(label);
    if (!cell) {
      if (map.size >= MAX_GROUPS) {
        this.groupOverflow[k] = true;
        return;
      }
      cell = newCell(this.m);
      map.set(label, cell);
    }
    addToCell(cell, this.m, nums);
  }

  /** Feed a row straight from the live accumulators (they have just classified it). */
  ingestLive(accs) {
    const p = this.plan;
    const d = accs[p.dateIdx];
    const ms = d.lastShape === SHAPE.DATE ? d.lastNum : NaN;
    for (let i = 0; i < this.m; i++) {
      const a = accs[p.measureIdxs[i]];
      this.nums[i] = a.lastShape === SHAPE.INT || a.lastShape === SHAPE.DEC ? a.lastNum : NaN;
    }
    const labels = p.dimIdxs.map((j) => (accs[j].lastShape === SHAPE.NULL ? null : accs[j].lastKey));
    this.ingest(ms, this.nums, labels);
  }

  /** Replay a row that was stored raw (the rows seen before the tracker existed). */
  ingestRaw(row, dc) {
    const p = this.plan;
    const ms = classify(row[p.dateIdx], dc) === SHAPE.DATE ? reg.num : NaN;
    for (let i = 0; i < this.m; i++) {
      const shape = classify(row[p.measureIdxs[i]], dc);
      this.nums[i] = shape === SHAPE.INT || shape === SHAPE.DEC ? reg.num : NaN;
    }
    const labels = p.dimIdxs.map((j) => (classify(row[j], dc) === SHAPE.NULL ? null : reg.text.length > 200 ? reg.text.slice(0, 200) : reg.text));
    this.ingest(ms, this.nums, labels);
  }

  result() {
    return {
      ...this.plan,
      rows: this.rows,
      buckets: this.bucketOverflow ? null : this.buckets,
      groups: this.groups.map((g, k) => (this.groupOverflow[k] ? null : g)),
    };
  }
}

/** Collector hook: called once when the table outgrows the row sample. Returns a tracker or null when nothing is worth tracking. */
export function startExact(accs, rows) {
  const plan = chooseTracked(accs, rows);
  return plan ? new ExactTracker(plan) : null;
}
