import type { ModelCall } from "@principal-ai/toolkit/copilotkit/measured-calls";

/** A call of the model, with the run it was for and what started that run. */
export type RecordedModelCall = ModelCall & {
  agentId: string;
  threadId: string;
  runId: string;
  initiatorKind: string | null;
  initiatorId: string | null;
};

type Sink = (call: RecordedModelCall) => void;

let sink: Sink | undefined;

/**
 * Where model calls are kept, chosen once at start-up. A module-level seam because a Bot is built
 * deep inside the agent roster, many parameters away from the database, and a missing sink (a test,
 * a deployment with no database) simply counts nothing.
 */
export const useModelCallSink = (next: Sink | undefined) => {
  sink = next;
};

export const reportModelCall: Sink = (call) => sink?.(call);
