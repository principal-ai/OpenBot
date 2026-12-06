import { expect, test } from "bun:test";
import { measureCalls } from "../src/copilotkit/measured-calls";

/**
 * What the provider says each model call used, passed on as the call ends.
 *
 * The provider reports usage on the `finish` part of a stream and on the result of a plain call. A
 * fake model that answers like one is enough to read what the wrapper reports, and that nothing about
 * the call changes on its way through.
 */

const usage = {
  inputTokens: { total: 1200, noCache: 200, cacheRead: 1000, cacheWrite: 0 },
  outputTokens: { total: 80, text: 60, reasoning: 20 },
};

function fake(parts: Record<string, unknown>[]) {
  return {
    specificationVersion: "v3" as const,
    provider: "fake-provider",
    modelId: "fake-model",
    supportedUrls: {},
    doGenerate: async () => ({
      content: [
        { type: "tool-call", toolName: "read_file", input: '{"path":"a"}' },
        { type: "text", text: "hi" },
      ],
      finishReason: { unified: "tool-calls", raw: "tool_use" },
      usage,
      warnings: [],
    }),
    doStream: async () => ({
      stream: new ReadableStream({
        start(controller) {
          for (const part of parts) controller.enqueue(part);
          controller.close();
        },
      }),
    }),
  };
}

const finish = {
  type: "finish",
  finishReason: { unified: "tool-calls", raw: "tool_use" },
  usage,
};

// biome-ignore lint/suspicious/noExplicitAny: the tests drive the wrapped model the way the SDK does.
const wrapped = (parts: Record<string, unknown>[], report: any) =>
  measureCalls({ model: fake(parts) as never } as never, report).model as any;

test("a streamed call reports the provider's own counts, and the stream passes on unchanged", async () => {
  const seen: unknown[] = [];
  const model = wrapped(
    [
      { type: "stream-start", warnings: [] },
      {
        type: "tool-call",
        toolCallId: "a",
        toolName: "search_tools",
        input: '{"q":"trails"}',
      },
      {
        type: "tool-call",
        toolCallId: "b",
        toolName: "list_trails",
        input: "x".repeat(500),
      },
      finish,
    ],
    (call: unknown) => seen.push(call),
  );
  const { stream } = await model.doStream({});
  const types: string[] = [];
  for (const reader = stream.getReader(); ; ) {
    const { done, value } = await reader.read();
    if (done) break;
    types.push(value.type);
  }
  expect(types).toEqual(["stream-start", "tool-call", "tool-call", "finish"]);
  expect(seen).toHaveLength(1);
  expect(seen[0]).toMatchObject({
    provider: "fake-provider",
    model: "fake-model",
    inputTokens: 1200,
    cacheReadTokens: 1000,
    cacheWriteTokens: 0,
    outputTokens: 80,
    reasoningTokens: 20,
    finishReason: "tool-calls",
    toolCalls: 2,
  });
  const tools = (seen[0] as { tools: { name: string; input: string }[] }).tools;
  expect(tools.map((tool) => tool.name)).toEqual([
    "search_tools",
    "list_trails",
  ]);
  expect(tools[0]?.input).toBe('{"q":"trails"}');
  expect(tools[1]?.input).toHaveLength(201);
});

test("a plain call reports too, and a count the provider left out is null, not zero", async () => {
  const seen: { inputTokens: number | null; toolCalls: number }[] = [];
  const model = wrapped([], (call: never) => seen.push(call));
  await model.doGenerate({});
  expect(seen[0]).toMatchObject({
    inputTokens: 1200,
    toolCalls: 1,
    tools: [{ name: "read_file", input: '{"path":"a"}' }],
  });

  const bare = wrapped(
    [
      {
        type: "finish",
        finishReason: { unified: "stop", raw: "stop" },
        usage: {
          inputTokens: { total: undefined },
          outputTokens: { total: undefined },
        },
      },
    ],
    (call: never) => seen.push(call),
  );
  const { stream } = await bare.doStream({});
  for (const reader = stream.getReader(); !(await reader.read()).done; );
  expect(seen[1]?.inputTokens).toBeNull();
});

test("a reporter that throws does not fail the call, and no reporter leaves the model alone", async () => {
  const model = wrapped(
    [{ type: "stream-start", warnings: [] }, finish],
    () => {
      throw new Error("no database");
    },
  );
  const { stream } = await model.doStream({});
  const reader = stream.getReader();
  await reader.read();
  expect((await reader.read()).value.type).toBe("finish");

  const configuration = { model: fake([]) as never } as never;
  expect(measureCalls(configuration, undefined)).toBe(configuration);
});
