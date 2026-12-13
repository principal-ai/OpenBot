import { describe, expect, test } from "bun:test";
import {
  OPEN_SUBSYSTEM_MODEL_TOOL,
  SUBSYSTEM_MODEL_TOOLS,
  SUBSYSTEM_MODEL_WALK_STEPS_TOOL,
  SUBSYSTEM_MODEL_WALKTHROUGH_TOOL,
} from "@principal-ai/shared/subsystem-model-tools";
import { subsystemModelTools } from "../src/subsystem-models/tools";

/**
 * A Bot showing the person a subsystem model.
 *
 * The tools do nothing but check what they were given: a client draws the model from the call. So
 * what matters is that a call a client could not draw is turned back with a sentence the Bot can
 * act on, and that every answer leaves the Bot saying its point in words.
 */

function run(name: string, args: unknown): Promise<string> {
  const tool = subsystemModelTools().find((each) => each.name === name);
  if (!tool) throw new Error(`no tool named ${name}`);
  return tool.execute(args as never);
}

const model = {
  components: [
    { alias: "api", name: "checkoutApi", construct: "function" },
    {
      alias: "store",
      name: "BookingStore",
      construct: "class",
      file: "src/store/bookingStore.ts",
    },
  ],
  trails: [
    {
      id: "book",
      title: "Book a slot",
      steps: [{ from: "api", to: "store", mechanism: "writes" }],
    },
  ],
};

describe("subsystem model tools", () => {
  test("every Bot holds the three tools a client draws from", () => {
    expect(subsystemModelTools().map((tool) => tool.name)).toEqual([
      ...SUBSYSTEM_MODEL_TOOLS,
    ]);
  });

  test("opening a model that hangs together says it is on screen", async () => {
    const answer = await run(OPEN_SUBSYSTEM_MODEL_TOOL, {
      title: "Booking",
      model,
    });
    expect(answer).toContain("Booking model is on the person's screen");
    expect(answer).toContain("in words");
  });

  test("a model with no trails opens", async () => {
    const answer = await run(OPEN_SUBSYSTEM_MODEL_TOOL, {
      title: "Booking",
      model: { components: model.components },
    });
    expect(answer).toContain("is on the person's screen");
  });

  test("a trail that names a component the model lacks is turned back", async () => {
    const answer = await run(OPEN_SUBSYSTEM_MODEL_TOOL, {
      title: "Booking",
      model: {
        ...model,
        trails: [
          {
            id: "book",
            title: "Book a slot",
            steps: [{ from: "api", to: "mailer", mechanism: "produces" }],
          },
        ],
      },
    });
    expect(answer).toContain("was not opened");
    expect(answer).toContain('"mailer"');
  });

  test("two components under one alias are turned back", async () => {
    const answer = await run(OPEN_SUBSYSTEM_MODEL_TOOL, {
      title: "Booking",
      model: {
        components: [model.components[0], model.components[0]],
        trails: [],
      },
    });
    expect(answer).toContain('share the alias "api"');
  });

  test("a model too large to carry in every later turn is turned back", async () => {
    const answer = await run(OPEN_SUBSYSTEM_MODEL_TOOL, {
      title: "Booking",
      model: {
        components: Array.from({ length: 80 }, (_, index) => ({
          alias: `c${index}`,
          name: `Component ${index}`,
          construct: "function",
          purpose: "x".repeat(1000),
        })),
        trails: [],
      },
    });
    expect(answer).toContain("too large");
  });

  test("a mechanism the diagram cannot draw is named in the answer", async () => {
    const answer = await run(OPEN_SUBSYSTEM_MODEL_TOOL, {
      title: "Booking",
      model: {
        ...model,
        trails: [
          {
            id: "book",
            title: "Book a slot",
            steps: [{ from: "api", to: "store", mechanism: "pokes" }],
          },
        ],
      },
    });
    expect(answer).toContain("was not opened");
    expect(answer).toContain("model.trails.0.steps.0.mechanism");
  });

  test("a walkthrough is set and points at the tool that walks it", async () => {
    const answer = await run(SUBSYSTEM_MODEL_WALKTHROUGH_TOOL, {
      question: "Where is a booking saved?",
      steps: [
        { id: "frame", title: "The flow", trailId: "book", body: "One hop." },
        {
          id: "persist",
          title: "Persist",
          trailId: "book",
          stepIndex: 0,
          body: "The API writes the booking.",
        },
      ],
    });
    expect(answer).toContain("walkthrough is set");
    expect(answer).toContain(SUBSYSTEM_MODEL_WALK_STEPS_TOOL);
  });

  test("two stops under one id are turned back", async () => {
    const stop = {
      id: "frame",
      title: "The flow",
      trailId: "book",
      body: "One hop.",
    };
    const answer = await run(SUBSYSTEM_MODEL_WALKTHROUGH_TOOL, {
      question: "Where is a booking saved?",
      steps: [stop, stop],
    });
    expect(answer).toContain('share the id "frame"');
  });

  test("one stop is a jump, and several are a walk", async () => {
    expect(
      await run(SUBSYSTEM_MODEL_WALK_STEPS_TOOL, { stepIds: ["persist"] }),
    ).toContain('is on "persist"');
    expect(
      await run(SUBSYSTEM_MODEL_WALK_STEPS_TOOL, {
        stepIds: ["frame", "persist"],
        pauseMs: 1800,
      }),
    ).toContain("walking 2 stops");
  });

  test("no stops moves nothing", async () => {
    expect(
      await run(SUBSYSTEM_MODEL_WALK_STEPS_TOOL, { stepIds: [] }),
    ).toContain("did not move");
  });
});
