import { test } from "node:test";
import assert from "node:assert/strict";
import { failureText, flowFailText, SETUP_WENT_THROUGH, SETUP_THEN_CANCELLED, setupWentThrough, setupThenCancelled, notSentText } from "./swapErrors.mjs";

test("nothing sent: the text is the plain reason, and the strip keeps 'Nothing moved'", () => {
  assert.equal(failureText({ base: "Failed on the network.", cancelled: false, setupLanded: 0 }), "Failed on the network.");
  assert.equal(flowFailText({ message: "Failed on the network.", cancelled: false, setupLanded: 0 }), "Failed on the network. Nothing moved.");
  assert.equal(flowFailText({ message: "x", cancelled: true, setupLanded: 0 }), "Cancelled in your wallet. Nothing moved.");
});

test("after setup landed: the swap failure says setup went through and no tokens were swapped", () => {
  const t = failureText({ base: "Failed on the network.", cancelled: false, setupLanded: 1 });
  assert.equal(t, `Failed on the network. ${SETUP_WENT_THROUGH}`);
  assert.match(t, /account setup went through/);
  assert.match(t, /no tokens were swapped/);
  assert.doesNotMatch(t, /Nothing moved|Nothing was sent/);
});

test("after setup landed: a cancelled main prompt is not 'no changes made'", () => {
  const t = failureText({ base: "Transaction cancelled. No changes made.", cancelled: true, setupLanded: 2 });
  assert.equal(t, SETUP_THEN_CANCELLED);
  assert.doesNotMatch(t, /Nothing moved|No changes made/);
});

test("after setup landed, the strip shows the status text as is (no 'Nothing moved' appended)", () => {
  const status = failureText({ base: "Reverted: x", cancelled: false, setupLanded: 1 });
  assert.equal(flowFailText({ message: status, cancelled: false, setupLanded: 1 }), status);
  assert.equal(flowFailText({ message: SETUP_THEN_CANCELLED, cancelled: true, setupLanded: 1 }), SETUP_THEN_CANCELLED);
});

test("the action noun: swap is the default and keeps today's text; deposit and withdrawal name themselves", () => {
  assert.equal(setupWentThrough(), SETUP_WENT_THROUGH);
  assert.equal(setupThenCancelled(), SETUP_THEN_CANCELLED);
  assert.equal(setupWentThrough("deposit"), "Your account setup went through; the deposit itself did not, so no tokens were deposited.");
  assert.equal(setupThenCancelled("withdrawal"), "Cancelled in your wallet. Your account setup went through; the withdrawal was not sent, so no tokens were withdrawn.");
  assert.equal(failureText({ base: "Failed.", cancelled: false, setupLanded: 1, action: "deposit" }), "Failed. Your account setup went through; the deposit itself did not, so no tokens were deposited.");
  assert.equal(failureText({ base: "x", cancelled: true, setupLanded: 1, action: "withdrawal" }), setupThenCancelled("withdrawal"));
  assert.equal(failureText({ base: "Failed.", cancelled: false, setupLanded: 0, action: "deposit" }), "Failed.");
  assert.equal(notSentText(), "The swap was not sent");
  assert.equal(notSentText("deposit"), "The deposit was not sent");
  assert.equal(setupWentThrough("nonsense"), SETUP_WENT_THROUGH); // an unknown noun falls back to swap
});

test("a pool create names itself: setup landed, the creation did not, no tokens moved", () => {
  assert.equal(setupWentThrough("creation"), "Your account setup went through; the pool creation itself did not, so no tokens were moved.");
  assert.equal(setupThenCancelled("creation"), "Cancelled in your wallet. Your account setup went through; the pool creation was not sent, so no tokens were moved.");
  assert.equal(failureText({ base: "Failed.", cancelled: false, setupLanded: 2, action: "creation" }), "Failed. Your account setup went through; the pool creation itself did not, so no tokens were moved.");
  assert.equal(notSentText("creation"), "The pool creation was not sent");
});
