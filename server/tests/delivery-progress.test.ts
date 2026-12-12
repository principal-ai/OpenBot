import { expect, test } from "bun:test";
import { createProgressReporter } from "../src/delivery/progress";
import type { DeliveryProgress } from "../src/delivery/types";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("the first thing the Bot does is written at once", async () => {
  const written: DeliveryProgress[] = [];
  const progress = createProgressReporter(async (latest) => {
    written.push(latest);
  }, 20);

  progress.tool({ id: "call_1", name: "list_trails" });
  await progress.stop();

  expect(written).toEqual([{ tools: [{ id: "call_1", name: "list_trails" }] }]);
});

test("what follows inside the quiet interval is written once, as the latest", async () => {
  const written: DeliveryProgress[] = [];
  const progress = createProgressReporter(async (latest) => {
    written.push(latest);
  }, 20);

  progress.tool({ id: "call_1", name: "list_trails" });
  progress.tool({ id: "call_1", name: "list_trails", args: { repo: "a/b" } });
  progress.text("Listing");
  progress.text("Listing the trails.");
  progress.tool({ id: "call_2", name: "get_trail" });
  await wait(60);
  await progress.stop();

  expect(written).toHaveLength(2);
  expect(written[1]).toEqual({
    tools: [
      { id: "call_1", name: "list_trails", args: { repo: "a/b" } },
      { id: "call_2", name: "get_trail" },
    ],
    text: "Listing the trails.",
  });
});

test("arguments too large to show are left out, and the name is kept", async () => {
  const written: DeliveryProgress[] = [];
  const progress = createProgressReporter(async (latest) => {
    written.push(latest);
  }, 20);

  progress.tool({
    id: "call_1",
    name: "write_file",
    args: { content: "x".repeat(5_000) },
  });
  await progress.stop();

  expect(written).toEqual([{ tools: [{ id: "call_1", name: "write_file" }] }]);
});

test("nothing is written after the turn has ended, and a failed write is dropped", async () => {
  let writes = 0;
  const progress = createProgressReporter(async () => {
    writes += 1;
    throw new Error("database is away");
  }, 20);

  progress.tool({ id: "call_1", name: "list_trails" });
  progress.tool({ id: "call_2", name: "get_trail" });
  await progress.stop();
  await wait(60);
  progress.text("Too late.");
  await wait(40);

  expect(writes).toBe(1);
});
