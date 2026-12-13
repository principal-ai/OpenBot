import {
  OPEN_SUBSYSTEM_MODEL_TOOL,
  SUBSYSTEM_MODEL_WALK_STEPS_TOOL,
  SUBSYSTEM_MODEL_WALKTHROUGH_TOOL,
} from "@principal-ai/shared/subsystem-model-tools";
import type { GrantedTool } from "@principal-ai/toolkit/granted-tool";
import { z } from "zod";

/**
 * The tools every Bot holds for showing the person a subsystem model: put it on their screen, set
 * the stops of a walk through its trails, and move between them.
 *
 * DRAWN BY THE CLIENT, FROM THE CALL. These write nothing and reach nothing. Each one checks what
 * it was given and answers the Bot in a sentence. The call itself, name and arguments, stays in the
 * conversation, and a client that can draw a model reads it from there: live where it watches the
 * run, and from the history where it polls, which is how a phone on the delivery routes sees it.
 *
 * A CLIENT THAT CANNOT DRAW IT SHOWS NOTHING, so every answer tells the Bot to say the point in
 * words too. That also keeps a turn that only moved the diagram from ending with nothing said,
 * which the delivery router counts as a failed message.
 *
 * THE MODEL RIDES IN THE CALL, because there is no store of models here: a Bot gets one from a
 * tool it was granted, or works it out by reading code, and hands over what should be drawn. It is
 * capped, since every later turn of the conversation carries it again.
 */

/** A model past this many characters of JSON is refused: it would ride in every later turn. */
const MAX_MODEL_CHARACTERS = 60_000;

const alias = z.string().trim().min(1).max(80);

const component = z
  .object({
    alias: alias.describe(
      'A short id for this component, unique in the model: "api", "store".',
    ),
    name: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .describe('The name the person reads: "checkoutApi", "BookingStore".'),
    construct: z
      .enum([
        "class",
        "function",
        "method",
        "interface",
        "type_alias",
        "enum",
        "store",
        "external",
        "custom_entity",
      ])
      .describe(
        "What kind of thing it is. `external` is a service outside this codebase.",
      ),
  })
  // The rest of a subsystem model's component (file, purl, symbol, process, role…) passes through.
  .passthrough();

const trailStep = z
  .object({
    from: alias.describe("The alias of the component this hop leaves."),
    to: alias.describe("The alias of the component this hop reaches."),
    mechanism: z
      .enum([
        "calls",
        "uses",
        "feeds",
        "produces",
        "writes",
        "reads",
        "watches",
        "registers-into",
      ])
      .describe("How `from` reaches `to`."),
    annotation: z
      .string()
      .trim()
      .max(300)
      .optional()
      .describe("One sentence on what this hop does."),
  })
  .passthrough();

const trail = z.object({
  id: z.string().trim().min(1).max(80),
  title: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .describe('What this path is, as the person would say it: "Book a slot".'),
  steps: z.array(trailStep).min(1).max(40),
});

const openParameters = z.object({
  title: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .describe('What the model is of, in a few words: "Booking".'),
  model: z.object({
    components: z.array(component).min(1).max(80),
    trails: z.array(trail).max(20).default([]),
  }),
});

const guideStep = z.object({
  id: z.string().trim().min(1).max(80),
  title: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .describe('A two or three word name for this stop: "Persist".'),
  trailId: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .describe("The trail this stop is on."),
  stepIndex: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe(
      "Which step of the trail, counting from 0. Leave out to show the whole trail.",
    ),
  body: z
    .string()
    .trim()
    .min(1)
    .max(400)
    .describe("What you say at this stop, in a sentence or two."),
  guidance: z
    .string()
    .trim()
    .max(400)
    .optional()
    .describe("One point to stress here, if there is one."),
});

const walkthroughParameters = z.object({
  question: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .describe("The question this walkthrough answers, as the person asked it."),
  steps: z.array(guideStep).min(1).max(20),
});

const walkStepsParameters = z.object({
  stepIds: z
    .array(z.string().trim().min(1).max(80))
    .min(1)
    .max(20)
    .describe(
      "The stops to show, in order. One id jumps straight to that stop.",
    ),
  pauseMs: z
    .number()
    .int()
    .min(0)
    .max(10_000)
    .optional()
    .describe("How long to rest on each stop. Leave out for a reading pace."),
});

/** The first thing wrong with what the Bot sent, as a sentence it can act on. */
function firstIssue(error: z.ZodError): string {
  const issue = error.issues[0];
  if (!issue) return "The arguments do not fit.";
  const where = issue.path.join(".");
  return where ? `${where}: ${issue.message}` : issue.message;
}

export function subsystemModelTools(): GrantedTool[] {
  return [
    {
      name: OPEN_SUBSYSTEM_MODEL_TOOL,
      ref: `subsystem-models/${OPEN_SUBSYSTEM_MODEL_TOOL}`,
      description: [
        "Put a subsystem model on the person's screen as a diagram: its components, and the trails (runtime paths) through them.",
        "Use it when a question is about how parts of the code work together and a picture would answer it better than a paragraph. Pass the model you got from a tool or worked out from the code; keep it to the components the answer needs.",
        "Open a model once in a conversation, then use the walkthrough tools to move around it. Not every screen can draw it, so still give the answer in words.",
      ].join(" "),
      parameters: openParameters,
      async execute(args) {
        const parsed = openParameters.safeParse(args);
        if (!parsed.success)
          return `The model was not opened. ${firstIssue(parsed.error)}`;
        const { title, model } = parsed.data;
        if (JSON.stringify(model).length > MAX_MODEL_CHARACTERS)
          return "The model was not opened: it is too large. Keep only the components and trails this answer needs.";
        const aliases = new Set<string>();
        for (const each of model.components) {
          if (aliases.has(each.alias))
            return `The model was not opened: two components share the alias "${each.alias}".`;
          aliases.add(each.alias);
        }
        const trailIds = new Set<string>();
        for (const each of model.trails) {
          if (trailIds.has(each.id))
            return `The model was not opened: two trails share the id "${each.id}".`;
          trailIds.add(each.id);
          for (const step of each.steps) {
            const missing = [step.from, step.to].find(
              (end) => !aliases.has(end),
            );
            if (missing)
              return `The model was not opened: trail "${each.id}" names "${missing}", which is not a component alias.`;
          }
        }
        return `The ${title} model is on the person's screen where their screen can draw it. Carry on with your answer in words; to walk them through a trail, set the stops with ${SUBSYSTEM_MODEL_WALKTHROUGH_TOOL}.`;
      },
    },
    {
      name: SUBSYSTEM_MODEL_WALKTHROUGH_TOOL,
      ref: `subsystem-models/${SUBSYSTEM_MODEL_WALKTHROUGH_TOOL}`,
      description: [
        "Set the stops of a walk through the model you opened: each stop shows one trail, or one step of it, with a sentence or two from you.",
        `Open the model first with ${OPEN_SUBSYSTEM_MODEL_TOOL}. Start with a stop on the whole trail, then one per step that matters; five stops is plenty.`,
        `This shows the first stop. Call ${SUBSYSTEM_MODEL_WALK_STEPS_TOOL} to move through the rest.`,
      ].join(" "),
      parameters: walkthroughParameters,
      async execute(args) {
        const parsed = walkthroughParameters.safeParse(args);
        if (!parsed.success)
          return `The walkthrough was not set. ${firstIssue(parsed.error)}`;
        const ids = new Set<string>();
        for (const step of parsed.data.steps) {
          if (ids.has(step.id))
            return `The walkthrough was not set: two stops share the id "${step.id}".`;
          ids.add(step.id);
        }
        return `The walkthrough is set, on its first stop. Call ${SUBSYSTEM_MODEL_WALK_STEPS_TOOL} with the stop ids to walk it, and say the conclusion in words as well.`;
      },
    },
    {
      name: SUBSYSTEM_MODEL_WALK_STEPS_TOOL,
      ref: `subsystem-models/${SUBSYSTEM_MODEL_WALK_STEPS_TOOL}`,
      description: [
        `Move the diagram through stops you set with ${SUBSYSTEM_MODEL_WALKTHROUGH_TOOL}: several ids walk them in order, resting on each; one id jumps to it.`,
        "Use the one-id form to answer a follow-up by pointing: when the person asks where something happens, show that stop and say it.",
      ].join(" "),
      parameters: walkStepsParameters,
      async execute(args) {
        const parsed = walkStepsParameters.safeParse(args);
        if (!parsed.success)
          return `The diagram did not move. ${firstIssue(parsed.error)}`;
        const { stepIds } = parsed.data;
        return stepIds.length === 1
          ? `The diagram is on "${stepIds[0]}". Say what it shows in a sentence.`
          : `The diagram is walking ${stepIds.length} stops. Say the conclusion in words; do not repeat each stop.`;
      },
    },
  ];
}
