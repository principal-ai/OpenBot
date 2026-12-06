/**
 * The tools a Bot calls to put a subsystem model in front of the person and walk them through it,
 * and what the screen that draws it reads from each call. The server runs them and does nothing
 * (server/src/subsystem-models/tools.ts): the call's own arguments, kept in the conversation, are
 * what a client draws from.
 *
 * The names and the walkthrough arguments are the ones the subsystem-modeling graph already takes
 * from an agent, so one Bot can drive that graph and a phone's alike.
 */
export const OPEN_SUBSYSTEM_MODEL_TOOL = "open_subsystem_model";
export const SUBSYSTEM_MODEL_WALKTHROUGH_TOOL =
  "subsystem_model_guided_walkthrough";
export const SUBSYSTEM_MODEL_WALK_STEPS_TOOL =
  "subsystem_model_walkthrough_steps";

export const SUBSYSTEM_MODEL_TOOLS = [
  OPEN_SUBSYSTEM_MODEL_TOOL,
  SUBSYSTEM_MODEL_WALKTHROUGH_TOOL,
  SUBSYSTEM_MODEL_WALK_STEPS_TOOL,
] as const;

/** One part of the subsystem: a function, class, store or outside service, under a short alias. */
export type SubsystemModelComponent = {
  alias: string;
  name: string;
  construct: string;
  [field: string]: unknown;
};

/** One hop of a trail: `from` reaches `to` by `mechanism`. Both are component aliases. */
export type SubsystemModelTrailStep = {
  from: string;
  to: string;
  mechanism: string;
  [field: string]: unknown;
};

/** A named runtime path through the model, as ordered steps. */
export type SubsystemModelTrail = {
  id: string;
  title: string;
  steps: SubsystemModelTrailStep[];
};

/** What `open_subsystem_model` carries: the model to draw. */
export type OpenSubsystemModel = {
  title: string;
  model: {
    components: SubsystemModelComponent[];
    trails: SubsystemModelTrail[];
  };
};

/** One stop of a walkthrough: a trail, or one step of it, with what the Bot says there. */
export type SubsystemModelGuideStep = {
  id: string;
  title: string;
  trailId: string;
  /** Left out, the stop frames the whole trail. */
  stepIndex?: number;
  body: string;
  guidance?: string;
};

/** What `subsystem_model_guided_walkthrough` carries. */
export type SubsystemModelWalkthrough = {
  question: string;
  steps: SubsystemModelGuideStep[];
};

/** What `subsystem_model_walkthrough_steps` carries. */
export type SubsystemModelWalkSteps = {
  stepIds: string[];
  pauseMs?: number;
};
