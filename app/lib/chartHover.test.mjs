import { test } from "node:test";
import assert from "node:assert/strict";
import { hoverIndex, tipLeft } from "./chartHover.mjs";

test("bars: each slot answers for its own bar, edges included", () => {
  // width 108, pad 4 -> inner 100, 10 bars of 10px
  assert.equal(hoverIndex(4, 108, 10, 4, "bars"), 0);
  assert.equal(hoverIndex(13, 108, 10, 4, "bars"), 0);
  assert.equal(hoverIndex(15, 108, 10, 4, "bars"), 1);
  assert.equal(hoverIndex(0, 108, 10, 4, "bars"), 0);
  assert.equal(hoverIndex(108, 108, 10, 4, "bars"), 9);
});

test("area: the nearest point, first and last at the edges", () => {
  // width 106, pad 6 -> inner 94, 5 points
  assert.equal(hoverIndex(6, 106, 5, 6, "area"), 0);
  assert.equal(hoverIndex(100, 106, 5, 6, "area"), 4);
  assert.equal(hoverIndex(53, 106, 5, 6, "area"), 2);
  assert.equal(hoverIndex(0, 106, 5, 6, "area"), 0);
});

test("one point is always the one", () => {
  assert.equal(hoverIndex(10, 100, 1, 6, "area"), 0);
  assert.equal(hoverIndex(10, 100, 1, 4, "bars"), 0);
});

test("outside the chart or an empty series gives none", () => {
  assert.equal(hoverIndex(-1, 100, 5, 4, "bars"), -1);
  assert.equal(hoverIndex(101, 100, 5, 4, "bars"), -1);
  assert.equal(hoverIndex(10, 100, 0, 4, "bars"), -1);
  assert.equal(hoverIndex(10, 0, 5, 4, "bars"), -1);
});

test("the tooltip stays inside the chart", () => {
  assert.equal(tipLeft(5, 80, 300), 0);
  assert.equal(tipLeft(150, 80, 300), 110);
  assert.equal(tipLeft(295, 80, 300), 220);
});
