// @requirement SDKL-WAIT-001
import { test } from "node:test";
import assert from "node:assert/strict";
import { FakeClock } from "../src/testing.ts";
import { waitUntil, WaitTimeoutError } from "../src/wait.ts";

test("polls on the clock until the result is done, and returns a result that is done at once without polling", async () => {
  const clock = new FakeClock();
  const states = ["running", "running", "done"];
  const polled: string[] = [];
  const result = await waitUntil({ status: "pending" }, async () => {
    const status = states.shift() ?? "done";
    polled.push(status);
    return { status };
  }, (current) => current.status === "done", clock, 500, 10_000);
  const immediate = await waitUntil({ status: "done" }, async (): Promise<{ status: string }> => {
    throw new Error("polled");
  }, (current) => current.status === "done", clock, 500, 10_000);

  assert.deepEqual([result, polled, clock.now()], [{ status: "done" }, ["running", "running", "done"], 1500]);
  assert.deepEqual(immediate, { status: "done" });
});

test("fails with WaitTimeoutError, keeping the last result, when the next poll would pass the deadline", async () => {
  const clock = new FakeClock();
  let polls = 0;
  const waiting = waitUntil({ status: "pending" }, async () => ({ status: `running ${++polls}` }), () => false, clock, 400, 1000);

  await assert.rejects(waiting, (error: unknown) => error instanceof WaitTimeoutError && error.name === "WaitTimeoutError" && (error.last as { status: string }).status === "running 2");
  assert.equal(clock.now(), 800);
});
