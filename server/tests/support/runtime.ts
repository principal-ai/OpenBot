import type {
  IntelligenceSettings,
  RuntimeCapabilities,
} from "../../src/config";

/**
 * The Intelligence settings of a config these tests loaded in Intelligence mode.
 *
 * SSE mode has none, so the type says they may be absent. A test that is about Intelligence mode
 * says so here and fails with a sentence if it was handed the other mode, instead of reading
 * through `undefined`.
 */
export function requireIntelligence(
  runtime: RuntimeCapabilities,
): IntelligenceSettings {
  if (runtime.mode !== "intelligence") {
    throw new Error("This test needs OPENBOT_RUNTIME_MODE=intelligence.");
  }
  return runtime.intelligence;
}
