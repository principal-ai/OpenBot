import { describe, expect, test } from "bun:test";
import type { RunAgentInput } from "@ag-ui/client";
import { Hono, type MiddlewareHandler } from "hono";
import { builtInModelFor } from "../src/admin/controls";
import { botModelOf } from "../src/agents/bot-model";
import type { AgentProfileStore } from "../src/agents/profile-store";
import type { AgentProfile } from "../src/agents/profile-types";
import { createAgentRoutes, parseAgentInput } from "../src/agents/routes";
import type { AppVariables } from "../src/auth/guards";
import {
  modelForRun,
  onOpenBotRunner,
  registeredAgentFromRow,
} from "../src/copilot";

/*
 * A Bot's own model: kept in its configuration, set through the Bot's own route from the models
 * the deployment offers, and handed to whatever chooses a run's model, which puts the person's
 * pick for the conversation before it and the deployment's default after it.
 */

const input = {
  name: "Front Desk",
  title: "Answers people",
  roleDescription: "Answer questions from people who write in.",
  visibility: "private" as const,
};

describe("the model kept on a Bot", () => {
  test("is read from its configuration, trimmed, and absent when it has none", () => {
    expect(botModelOf({ model: " claude-haiku-5-5 " })).toBe(
      "claude-haiku-5-5",
    );
    for (const configuration of [
      null,
      undefined,
      "claude-haiku-5-5",
      {},
      { model: "" },
      { model: "   " },
      { model: 7 },
    ])
      expect(botModelOf(configuration)).toBeUndefined();
  });

  test("travels with a Bot that runs here, and with one at an address", () => {
    const row = {
      id: "bot-1",
      name: "Front Desk",
      title: "",
      roleDescription: "Answer.",
    };
    expect(
      registeredAgentFromRow({
        ...row,
        type: "built_in",
        configuration: { systemPrompt: "Answer.", model: "claude-haiku-5-5" },
      }),
    ).toMatchObject({ type: "built_in", model: "claude-haiku-5-5" });
    expect(
      registeredAgentFromRow({
        ...row,
        type: "remote_ag_ui",
        configuration: {
          endpoint: "https://agent.example.test/ag-ui",
          model: "claude-haiku-5-5",
        },
      }),
    ).toMatchObject({ type: "remote_ag_ui", model: "claude-haiku-5-5" });
    expect(
      registeredAgentFromRow({
        ...row,
        type: "built_in",
        configuration: { systemPrompt: "Answer." },
      }),
    ).not.toHaveProperty("model");
  });

  test("is kept when a check-in runs a remote Bot on Principal AI's own runner", () => {
    const remote = registeredAgentFromRow({
      id: "bot-1",
      name: "Front Desk",
      title: "",
      roleDescription: "Answer.",
      type: "remote_ag_ui",
      configuration: {
        endpoint: "https://agent.example.test/ag-ui",
        model: "claude-haiku-5-5",
      },
    });
    if (!remote) throw new Error("expected a Bot");
    expect(onOpenBotRunner(remote)).toMatchObject({
      type: "built_in",
      model: "claude-haiku-5-5",
    });
  });
});

describe("a run of a Bot that has its own model", () => {
  const deployment = { provider: "openai" as const, defaultModel: "gpt-5.5" };
  const run = {
    threadId: "thread-1",
    runId: "r",
    messages: [],
    tools: [],
    context: [],
    state: {},
    forwardedProps: {},
  } as RunAgentInput;

  test("hands the Bot's model to whatever chooses, and uses what it answers", async () => {
    const asked: (string | undefined)[] = [];
    const result = await modelForRun(
      deployment,
      run,
      async (_input, botModel) => {
        asked.push(botModel);
        return { model: botModel ?? "gpt-5.5", listed: true };
      },
      "gpt-6-luna",
    );
    expect(asked).toEqual(["gpt-6-luna"]);
    expect(result).toMatchObject({ defaultModel: "gpt-6-luna", listed: true });
  });

  test("the usage gate names the Bot's model, with and without a conversation", async () => {
    const asked: unknown[][] = [];
    const deps = {
      builtInModel: "openai/gpt-5.5",
      pickedModel: async (
        actorId: string,
        threadId: string | null,
        botModel?: string,
      ) => {
        asked.push([actorId, threadId, botModel]);
        return botModel;
      },
    };
    expect(
      await builtInModelFor(deps, "user-1", "thread-1", "gpt-6-luna"),
    ).toBe("openai/gpt-6-luna");
    expect(await builtInModelFor(deps, "user-1", null, "gpt-6-luna")).toBe(
      "openai/gpt-6-luna",
    );
    // No conversation and no model of its own: nothing to choose, so nothing is asked.
    expect(await builtInModelFor(deps, "user-1", null)).toBe("openai/gpt-5.5");
    expect(asked).toEqual([
      ["user-1", "thread-1", "gpt-6-luna"],
      ["user-1", null, "gpt-6-luna"],
    ]);
  });
});

describe("setting a Bot's model", () => {
  test("absent leaves it alone; null and empty put it back on the default", () => {
    expect(parseAgentInput(input)).toEqual({ ok: true, value: { ...input } });
    for (const model of [null, "", "   "])
      expect(parseAgentInput({ ...input, model })).toEqual({
        ok: true,
        value: { ...input, model: "" },
      });
    expect(parseAgentInput({ ...input, model: " gpt-6-luna " })).toEqual({
      ok: true,
      value: { ...input, model: "gpt-6-luna" },
    });
  });

  test.each([[7], [true], [["gpt-6-luna"]], ["m".repeat(201)]])(
    "refuses a model that is not a short id: %p",
    (model) => {
      expect(parseAgentInput({ ...input, model })).toEqual({
        ok: false,
        error: "Send a model id, or null for the default.",
      });
    },
  );

  const actor = { id: "user-1", email: "member@openbot.test", role: "user" };
  const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    context.set("actor", actor as never);
    await next();
  };
  const profile = (overrides: Partial<AgentProfile> = {}): AgentProfile => ({
    id: "agent-1",
    ...input,
    avatarSeed: "front-desk",
    ownerUserId: actor.id,
    systemOwned: false,
    hidden: false,
    pinned: false,
    deletedAt: null,
    endpoint: null,
    hasAuth: false,
    hasCallbackToken: false,
    isolated: false,
    browser: true,
    ...overrides,
  });

  function app(current: AgentProfile, offered: string[] | undefined) {
    const updates: unknown[] = [];
    const store = {
      get: async () => current,
      update: async (_actor: unknown, id: string, sent: { model?: string }) => {
        updates.push(sent);
        return profile({
          id,
          model: sent.model === undefined ? current.model : sent.model || null,
        });
      },
    } as unknown as AgentProfileStore;
    const routes = new Hono<{ Variables: AppVariables }>();
    routes.route(
      "/",
      createAgentRoutes(
        store,
        requireUser,
        false,
        undefined,
        new Set(),
        undefined,
        false,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        offered ? { allows: async (id) => offered.includes(id) } : undefined,
      ),
    );
    const patch = (body: unknown) =>
      routes.request("http://openbot.test/agent-1", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    return { patch, updates };
  }

  test("a model the deployment offers is saved and answered on the Bot", async () => {
    const { patch, updates } = app(profile(), ["gpt-6-luna"]);
    const response = await patch({ ...input, model: "gpt-6-luna" });
    expect(response.status).toBe(200);
    expect(updates).toEqual([{ ...input, model: "gpt-6-luna" }]);
    expect((await response.json()).agent.model).toBe("gpt-6-luna");
  });

  test("a model it does not offer is refused, and nothing is saved", async () => {
    for (const offered of [["gpt-6-luna"], undefined]) {
      const { patch, updates } = app(profile(), offered);
      const response = await patch({ ...input, model: "gpt-image-2" });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({
        error: "That model isn't available. Pick another one.",
      });
      expect(updates).toEqual([]);
    }
  });

  test("the model it already has rides along on another edit, offered or not", async () => {
    const { patch, updates } = app(profile({ model: "gpt-retired" }), []);
    const response = await patch({
      ...input,
      name: "Reception",
      model: "gpt-retired",
    });
    expect(response.status).toBe(200);
    expect(updates).toHaveLength(1);
  });

  test("going back to the default is never refused", async () => {
    const { patch, updates } = app(profile({ model: "gpt-6-luna" }), []);
    const response = await patch({ ...input, model: null });
    expect(response.status).toBe(200);
    expect(updates).toEqual([{ ...input, model: "" }]);
    expect((await response.json()).agent.model).toBeNull();
  });
});
