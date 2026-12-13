import {
  type BuiltInAgentClassicConfig,
  type BuiltInAgentConfiguration,
  resolveModel,
} from "@copilotkit/runtime/v2";

// The model contract of the runtime we ship, as `last-step.ts` reads it.
type Model = Extract<
  BuiltInAgentClassicConfig["model"],
  { specificationVersion: "v3" }
>;
type CallOptions = Parameters<Model["doStream"]>[0];
type StreamResult = Awaited<ReturnType<Model["doStream"]>>;
type Part = StreamResult["stream"] extends ReadableStream<infer P> ? P : never;
type GenerateResult = Awaited<ReturnType<Model["doGenerate"]>>;

/** One call of the model, as the provider reported it. A count the provider did not give is null. */
export type ModelCall = {
  provider: string;
  model: string;
  inputTokens: number | null;
  /** The part of the input the provider read from its cache, when it says. */
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
  finishReason: string;
  /** How many tools the model asked for in this call. */
  toolCalls: number;
  /**
   * Which tools, in the order asked, each with the start of its input. The name is kept as the
   * model wrote it, whether or not Principal AI knows the tool: a call that is not listed cannot be
   * explained later.
   */
  tools: ToolAsked[];
  durationMs: number;
};

/** One tool the model asked for. `input` is cut short: it says what was asked, not everything. */
export type ToolAsked = { name: string; input: string };

const INPUT_PREVIEW = 200;

const asked = (name: string, input: unknown): ToolAsked => {
  const text = typeof input === "string" ? input : JSON.stringify(input ?? "");
  return {
    name,
    input:
      text.length > INPUT_PREVIEW ? `${text.slice(0, INPUT_PREVIEW)}…` : text,
  };
};

type Usage = GenerateResult["usage"];

const count = (value: number | undefined): number | null =>
  typeof value === "number" ? value : null;

function callOf(
  inner: Model,
  usage: Usage | undefined,
  finishReason: string,
  tools: ToolAsked[],
  startedAt: number,
): ModelCall {
  return {
    provider: inner.provider,
    model: inner.modelId,
    inputTokens: count(usage?.inputTokens.total),
    cacheReadTokens: count(usage?.inputTokens.cacheRead),
    cacheWriteTokens: count(usage?.inputTokens.cacheWrite),
    outputTokens: count(usage?.outputTokens.total),
    reasoningTokens: count(usage?.outputTokens.reasoning),
    finishReason,
    toolCalls: tools.length,
    tools,
    durationMs: Math.round(performance.now() - startedAt),
  };
}

/**
 * Say, for every call the model makes, what the provider reported it used.
 *
 * WHY. A saved run keeps only the last call's input count, so what a run cost, and what a
 * conversation that keeps growing costs, could only be guessed. The provider's own report is the
 * figure to keep: it ends every call, as the `usage` on the stream's `finish` part.
 *
 * WHERE. Innermost, around the model the runtime resolves, so a call the other wrappers make on
 * their own (a nudge after an unkept promise asks the model a second time inside one step) is
 * counted as the call it is. Nothing about the call changes; the part that carries the usage is
 * passed on as it arrives.
 *
 * `report` must not throw, and a throw is swallowed anyway: a run is not worth failing over a count.
 * A configuration the runtime builds from a factory, or a model it cannot resolve here, is returned
 * as it is.
 */
export function measureCalls(
  configuration: BuiltInAgentConfiguration,
  report: ((call: ModelCall) => void) | undefined,
): BuiltInAgentConfiguration {
  if (!report || "factory" in configuration) return configuration;
  let model: unknown;
  try {
    model = resolveModel(configuration.model, configuration.apiKey);
  } catch {
    return configuration;
  }
  if (!isModel(model)) return configuration;
  const inner = model;

  const say = (call: ModelCall) => {
    try {
      report(call);
    } catch {
      // A count that cannot be kept is not worth a failed run.
    }
  };

  const doStream = async (options: CallOptions): Promise<StreamResult> => {
    const startedAt = performance.now();
    const result = await inner.doStream(options);
    const tools: ToolAsked[] = [];
    let said = false;
    return {
      ...result,
      stream: result.stream.pipeThrough(
        new TransformStream<Part, Part>({
          transform(part, controller) {
            if (part.type === "tool-call")
              tools.push(asked(part.toolName, part.input));
            if (part.type === "finish" && !said) {
              said = true;
              say(
                callOf(
                  inner,
                  part.usage,
                  part.finishReason.unified,
                  tools,
                  startedAt,
                ),
              );
            }
            controller.enqueue(part);
          },
        }),
      ),
    };
  };

  const doGenerate = async (options: CallOptions): Promise<GenerateResult> => {
    const startedAt = performance.now();
    const result = await inner.doGenerate(options);
    say(
      callOf(
        inner,
        result.usage,
        result.finishReason.unified,
        result.content.flatMap((part) =>
          part.type === "tool-call" ? [asked(part.toolName, part.input)] : [],
        ),
        startedAt,
      ),
    );
    return result;
  };

  const wrapped: Model = {
    specificationVersion: "v3",
    provider: inner.provider,
    modelId: inner.modelId,
    supportedUrls: inner.supportedUrls,
    doGenerate,
    doStream,
  };
  return { ...configuration, model: wrapped };
}

function isModel(model: unknown): model is Model {
  return (
    typeof model === "object" &&
    model !== null &&
    (model as { specificationVersion?: unknown }).specificationVersion === "v3"
  );
}
