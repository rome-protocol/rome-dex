import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { THEME_INIT, THEME_KEY, THEME_ON_KEY, applyTheme, clearTheme, parseChoice, resolveTheme, serializeChoice } from "./theme.mjs";

test("the stored choice is read in the Rome app's shape; anything else is system", () => {
  assert.equal(parseChoice(serializeChoice("dark")), "dark");
  assert.equal(parseChoice(serializeChoice("light")), "light");
  assert.equal(parseChoice('{"state":{"preference":"system"}}'), "system");
  for (const bad of [null, undefined, "", "{nope", "[]", '{"state":{"preference":"blue"}}', '{"state":{}}', "dark"]) assert.equal(parseChoice(bad), "system", String(bad));
});

test("system follows the computer; light and dark do not", () => {
  assert.equal(resolveTheme("system", true), "dark");
  assert.equal(resolveTheme("system", false), "light");
  assert.equal(resolveTheme("light", true), "light");
  assert.equal(resolveTheme("dark", false), "dark");
});

function fakeRoot() {
  const attrs = new Map(); const classes = new Set();
  return { attrs, classes, style: { colorScheme: "" },
    setAttribute: (k, v) => attrs.set(k, v), removeAttribute: (k) => attrs.delete(k),
    classList: { toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)), remove: (c) => classes.delete(c) } };
}

test("applyTheme sets the attributes and the dark class; clearTheme takes them all off", () => {
  const r = fakeRoot();
  applyTheme(r, "dark");
  assert.equal(r.attrs.get("data-rome-theme"), "dark"); assert.equal(r.attrs.get("data-theme"), "dark");
  assert.ok(r.classes.has("dark")); assert.equal(r.style.colorScheme, "dark");
  applyTheme(r, "light");
  assert.ok(!r.classes.has("dark")); assert.equal(r.attrs.get("data-rome-theme"), "light");
  clearTheme(r);
  assert.equal(r.attrs.size, 0); assert.equal(r.classes.size, 0); assert.equal(r.style.colorScheme, "");
});

// Runs the head script against a fake page.
function runInit(store, osDark) {
  const r = fakeRoot();
  const sandbox = { localStorage: { getItem: (k) => store[k] ?? null }, window: { matchMedia: () => ({ matches: osDark }) }, document: { documentElement: r } };
  vm.runInNewContext(THEME_INIT, sandbox);
  return r;
}

test("the head script does nothing until an earlier visit saw the switch on", () => {
  assert.equal(runInit({ [THEME_KEY]: serializeChoice("dark") }, true).attrs.size, 0);
  assert.equal(runInit({}, true).attrs.size, 0);
});

test("the head script applies the remembered choice, and system follows the computer", () => {
  assert.equal(runInit({ [THEME_ON_KEY]: "1", [THEME_KEY]: serializeChoice("light") }, true).attrs.get("data-rome-theme"), "light");
  assert.equal(runInit({ [THEME_ON_KEY]: "1", [THEME_KEY]: serializeChoice("dark") }, false).attrs.get("data-rome-theme"), "dark");
  assert.equal(runInit({ [THEME_ON_KEY]: "1" }, true).attrs.get("data-rome-theme"), "dark");
  assert.equal(runInit({ [THEME_ON_KEY]: "1", [THEME_KEY]: "{broken" }, false).attrs.get("data-rome-theme"), "light");
  assert.ok(runInit({ [THEME_ON_KEY]: "1", [THEME_KEY]: serializeChoice("dark") }, false).classes.has("dark"));
});

test("the head script never throws when storage is blocked", () => {
  const r = fakeRoot();
  vm.runInNewContext(THEME_INIT, { localStorage: { getItem() { throw new Error("blocked"); } }, window: { matchMedia: () => ({ matches: true }) }, document: { documentElement: r } });
  assert.equal(r.attrs.size, 0);
});
