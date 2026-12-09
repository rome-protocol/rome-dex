// A small metrics registry: counters, gauges and fixed-bucket histograms, rendered in the Prometheus text
// exposition format (version 0.0.4). No dependency, no Next.js imports.
// Hot path: inc / set / observe take the label VALUES as an array, build one string key and touch one number (a histogram
// touches one bucket). Buckets are fixed when the histogram is made. A metric holds at most MAX_SERIES label
// combinations; a new combination past that is dropped, so a bad label can never grow memory without bound.
// Registering a name twice returns the first instrument, so every module copy that Next.js bundles feeds the same one.

export const MAX_SERIES = 500;
const SEP = "\u0000";
const sameList = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

const escapeLabel = (v) => String(v).replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/"/g, '\\"');
const escapeHelp = (v) => String(v).replace(/\\/g, "\\\\").replace(/\n/g, "\\n");
const fmt = (n) => (n === Infinity ? "+Inf" : n === -Infinity ? "-Inf" : Number.isNaN(n) ? "NaN" : String(n));
const labelText = (names, values, extra = "") => {
  const parts = names.map((n, i) => `${n}="${escapeLabel(values[i] ?? "")}"`);
  if (extra) parts.push(extra);
  return parts.length ? `{${parts.join(",")}}` : "";
};

/** A fresh registry. The app uses the shared one in appMetrics.mjs; tests make their own. */
export function createRegistry() {
  /** @type {Map<string, { type: string, help: string, names: string[], series: Map<string, any>, buckets?: number[] }>} */
  const metrics = new Map();

  function define(type, name, help, names, buckets) {
    const have = metrics.get(name);
    if (have) {
      if (have.type !== type || !sameList(have.names, names)) throw new Error(`metric ${name} is already defined differently`);
      return have;
    }
    const m = { type, help, names, series: new Map(), buckets };
    metrics.set(name, m);
    return m;
  }
  // The series for a label combination, or null when the metric is full.
  function seriesOf(m, values, make) {
    const key = values.length === 1 ? String(values[0]) : values.join(SEP);
    let s = m.series.get(key);
    if (s === undefined) {
      if (m.series.size >= MAX_SERIES) return null;
      s = make(values);
      m.series.set(key, s);
    }
    return s;
  }

  /** @param {string[]} [names] label names */
  function counter(name, help, names = []) {
    const m = define("counter", name, help, names);
    return {
      /** Adds `n` (default 1; never negative) to the series for these label values. */
      inc(values = [], n = 1) {
        const s = seriesOf(m, values, (v) => ({ values: [...v], n: 0 }));
        if (s && n > 0) s.n += n;
      },
      /** Sets the total of a series that is counted elsewhere (a row count in a database); it only ever moves up. */
      setTotal(values, n) {
        const s = seriesOf(m, values, (v) => ({ values: [...v], n: 0 }));
        if (s && n > s.n) s.n = n;
      },
      /** A handle bound to one label combination, made once so the hot path does no key building. */
      child(values) {
        const s = seriesOf(m, values, (v) => ({ values: [...v], n: 0 }));
        return { inc(n = 1) { if (s && n > 0) s.n += n; } };
      },
    };
  }

  function gauge(name, help, names = []) {
    const m = define("gauge", name, help, names);
    return {
      set(values, v) {
        const s = seriesOf(m, values, (vals) => ({ values: [...vals], n: 0 }));
        if (s) s.n = v;
      },
      /** Forgets every series, for a gauge that is filled again at each scrape. */
      reset() { m.series.clear(); },
    };
  }

  /** @param {number[]} buckets upper bounds, ascending; +Inf is added when rendering */
  function histogram(name, help, names, buckets) {
    const b = [...buckets];
    const m = define("histogram", name, help, names, b);
    const bounds = m.buckets;
    return {
      observe(values, v) {
        const s = seriesOf(m, values, (vals) => ({ values: [...vals], counts: new Array(bounds.length + 1).fill(0), sum: 0, count: 0 }));
        if (!s) return;
        let i = 0;
        while (i < bounds.length && v > bounds[i]) i++;
        s.counts[i] += 1;
        s.sum += v;
        s.count += 1;
      },
      /** A handle bound to one label combination, made once so the hot path does no key building. */
      child(values) {
        const s = seriesOf(m, values, (vals) => ({ values: [...vals], counts: new Array(bounds.length + 1).fill(0), sum: 0, count: 0 }));
        return {
          observe(v) {
            if (!s) return;
            let i = 0;
            while (i < bounds.length && v > bounds[i]) i++;
            s.counts[i] += 1;
            s.sum += v;
            s.count += 1;
          },
        };
      },
    };
  }

  /** The whole registry in the Prometheus text format. */
  function render() {
    const out = [];
    for (const [name, m] of metrics) {
      out.push(`# HELP ${name} ${escapeHelp(m.help)}`, `# TYPE ${name} ${m.type}`);
      for (const s of m.series.values()) {
        if (m.type === "histogram") {
          let cum = 0;
          m.buckets.forEach((le, i) => { cum += s.counts[i]; out.push(`${name}_bucket${labelText(m.names, s.values, `le="${fmt(le)}"`)} ${cum}`); });
          cum += s.counts[m.buckets.length];
          out.push(`${name}_bucket${labelText(m.names, s.values, 'le="+Inf"')} ${cum}`);
          out.push(`${name}_sum${labelText(m.names, s.values)} ${fmt(s.sum)}`, `${name}_count${labelText(m.names, s.values)} ${s.count}`);
        } else {
          out.push(`${name}${labelText(m.names, s.values)} ${fmt(s.n)}`);
        }
      }
    }
    return out.join("\n") + "\n";
  }

  return { counter, gauge, histogram, render };
}
