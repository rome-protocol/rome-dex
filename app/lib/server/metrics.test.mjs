import { test } from "node:test";
import assert from "node:assert/strict";
import { createRegistry, MAX_SERIES } from "./metrics.mjs";

test("counter: renders HELP, TYPE and one line per label combination; never goes down", () => {
  const r = createRegistry();
  const c = r.counter("t_total", "Things.", ["a", "b"]);
  c.inc(["x", "y"]); c.inc(["x", "y"], 2); c.inc(["x", "z"]); c.inc(["x", "y"], -5);
  assert.equal(r.render(), '# HELP t_total Things.\n# TYPE t_total counter\nt_total{a="x",b="y"} 3\nt_total{a="x",b="z"} 1\n');
});

test("counter without labels renders a bare name", () => {
  const r = createRegistry();
  r.counter("n_total", "N.").inc();
  assert.match(r.render(), /^n_total 1$/m);
});

test("gauge: set replaces the value, reset forgets every series", () => {
  const r = createRegistry();
  const g = r.gauge("g", "G.", ["chain"]);
  g.set(["1"], 4.5); g.set(["1"], 2.5); g.set(["2"], 0);
  assert.match(r.render(), /g\{chain="1"\} 2\.5\ng\{chain="2"\} 0/);
  g.reset();
  assert.ok(!r.render().includes("g{"));
});

test("histogram: cumulative buckets, +Inf, sum and count; a value on a bound counts in that bucket", () => {
  const r = createRegistry();
  const h = r.histogram("d_seconds", "D.", ["route"], [0.1, 1]);
  h.observe(["/a"], 0.05); h.observe(["/a"], 0.1); h.observe(["/a"], 0.5); h.observe(["/a"], 7);
  const text = r.render();
  assert.match(text, /# TYPE d_seconds histogram/);
  assert.match(text, /d_seconds_bucket\{route="\/a",le="0.1"\} 2/);
  assert.match(text, /d_seconds_bucket\{route="\/a",le="1"\} 3/);
  assert.match(text, /d_seconds_bucket\{route="\/a",le="\+Inf"\} 4/);
  assert.match(text, /d_seconds_sum\{route="\/a"\} 7\.65/);
  assert.match(text, /d_seconds_count\{route="\/a"\} 4/);
});

test("label values and help text are escaped", () => {
  const r = createRegistry();
  r.counter("e_total", "Line\nbreak.", ["v"]).inc(['a"b\\c\nd']);
  const text = r.render();
  assert.ok(text.includes("# HELP e_total Line\\nbreak."));
  assert.ok(text.includes('e_total{v="a\\"b\\\\c\\nd"} 1'));
});

test("defining a name again returns the same instrument's series; a different shape throws", () => {
  const r = createRegistry();
  r.counter("same_total", "S.", ["a"]).inc(["x"]);
  r.counter("same_total", "S.", ["a"]).inc(["x"]);
  assert.match(r.render(), /same_total\{a="x"\} 2/);
  assert.throws(() => r.gauge("same_total", "S.", ["a"]));
  assert.throws(() => r.counter("same_total", "S.", ["b"]));
});

test("a metric holds at most MAX_SERIES label combinations; the rest are dropped, existing ones still count", () => {
  const r = createRegistry();
  const c = r.counter("cap_total", "C.", ["k"]);
  for (let i = 0; i < MAX_SERIES + 50; i++) c.inc([`k${i}`]);
  c.inc(["k0"]);
  const lines = r.render().split("\n").filter((l) => l.startsWith("cap_total{"));
  assert.equal(lines.length, MAX_SERIES);
  assert.ok(lines.includes('cap_total{k="k0"} 2'));
});

test("the output ends with a newline and an empty registry renders nothing but that", () => {
  assert.equal(createRegistry().render(), "\n");
});

test("child() handles feed the same series as inc and observe", () => {
  const r = createRegistry();
  const c = r.counter("c_total", "c", ["a"]);
  c.child(["x"]).inc(); c.inc(["x"]); c.child(["x"]).inc(2);
  const h = r.histogram("h_seconds", "h", ["a"], [1, 2]);
  h.child(["x"]).observe(0.5); h.observe(["x"], 1.5);
  const text = r.render();
  assert.ok(text.includes('c_total{a="x"} 4'));
  assert.ok(text.includes('h_seconds_bucket{a="x",le="1"} 1'));
  assert.ok(text.includes('h_seconds_count{a="x"} 2'));
});
