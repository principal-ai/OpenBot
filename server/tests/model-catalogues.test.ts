import { describe, expect, test } from "bun:test";
import { builtInModelFor } from "../src/admin/controls";
import { modelForRun } from "../src/copilot";
import { createModelCatalogue } from "../src/model-catalogue";
import { createModelCatalogues } from "../src/model-catalogues";

const GATEWAY_OPENAI = "https://gateway.test/openai/v1";
const GATEWAY_ANTHROPIC = "https://gateway.test/anthropic/v1";
const ids = (...names: string[]) => ({ data: names.map((id) => ({ id })) });

/** Answers each listing URL with what the test says it lists; anything else is a 500. */
function fetcher(listings: Record<string, unknown>): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input).split("?")[0] ?? "";
    return url in listings
      ? Response.json(listings[url])
      : new Response("no", { status: 500 });
  }) as typeof fetch;
}

/** A deployment on the OpenAI format first, holding an Anthropic credential too. */
function deployment(input: {
  environment: Record<string, string>;
  listings: Record<string, unknown>;
  defaultModel: string;
  allowed?: string[];
}) {
  const shared = {
    apiKey: async () => "key",
    environment: input.environment,
    fetch: fetcher(input.listings),
    capabilitiesUrl: null,
    log: () => {},
    ...(input.allowed
      ? { allowlist: () => ({ enabled: true, models: input.allowed ?? [] }) }
      : {}),
  };
  return createModelCatalogues(
    {
      provider: "openai",
      catalogue: createModelCatalogue({
        ...shared,
        model: {
          provider: "openai",
          defaultModel: input.defaultModel,
          pinned: true,
        },
      }),
    },
    {
      provider: "anthropic",
      catalogue: createModelCatalogue({
        ...shared,
        model: { provider: "anthropic", defaultModel: "" },
        second: true,
      }),
    },
  );
}

const gateway = (allowed?: string[], anthropicListing: unknown = undefined) =>
  deployment({
    environment: {
      OPENAI_BASE_URL: GATEWAY_OPENAI,
      ANTHROPIC_BASE_URL: GATEWAY_ANTHROPIC,
    },
    defaultModel: "deepseek-v4.1-flash",
    listings: {
      [`${GATEWAY_OPENAI}/models`]: ids(
        "deepseek-v4.1-flash",
        "claude-haiku-5-5",
        "gpt-6-luna",
      ),
      ...(anthropicListing === null
        ? {}
        : {
            [`${GATEWAY_ANTHROPIC}/models`]:
              anthropicListing ??
              ids("deepseek-v4.1-flash", "claude-haiku-5-5", "gpt-6-luna"),
          }),
    },
    ...(allowed ? { allowed } : {}),
  });

const sentTo = async (catalogue: ReturnType<typeof gateway>) =>
  Object.fromEntries(
    (await catalogue.read()).models.map((model) => [model.id, model.provider]),
  );

describe("a deployment with a credential for both providers", () => {
  test("a gateway that lists every model at both addresses: each is offered once, Claude on Anthropic's and the rest on OpenAI's", async () => {
    const catalogue = gateway();
    expect(await sentTo(catalogue)).toEqual({
      "deepseek-v4.1-flash": "openai",
      "gpt-6-luna": "openai",
      "claude-haiku-5-5": "anthropic",
    });
    expect((await catalogue.read()).default).toBe("deepseek-v4.1-flash");
    expect(catalogue.providers).toEqual(["openai", "anthropic"]);
    expect(await catalogue.providerOf("claude-haiku-5-5")).toBe("anthropic");
    expect(await catalogue.providerOf("deepseek-v4.1-flash")).toBe("openai");
  });

  test("a run is told the provider only when its model is served by the other one", async () => {
    const catalogue = gateway();
    expect(await catalogue.choose({ model: "claude-haiku-5-5" })).toMatchObject(
      { model: "claude-haiku-5-5", provider: "anthropic", listed: true },
    );
    const own = await catalogue.choose(null);
    expect(own.model).toBe("deepseek-v4.1-flash");
    expect(own.provider).toBeUndefined();
    // A model nothing offers lands on the default, on the deployment's own provider.
    const gone = await catalogue.choose({ model: "claude-retired" });
    expect(gone.model).toBe("deepseek-v4.1-flash");
    expect(gone.provider).toBeUndefined();
  });

  test("each provider's own listing, with nothing in common: both are offered, each on its own", async () => {
    const catalogue = deployment({
      environment: {},
      defaultModel: "gpt-5.5",
      listings: {
        "https://api.openai.com/v1/models": ids("gpt-5.5"),
        "https://api.anthropic.com/v1/models": {
          data: [{ id: "claude-haiku-5-5", type: "model" }],
        },
      },
    });
    expect(await sentTo(catalogue)).toEqual({
      "gpt-5.5": "openai",
      "claude-haiku-5-5": "anthropic",
    });
  });

  test("in a team a model is offered when it is allowed under the provider it is sent to", async () => {
    const allowed = gateway(["anthropic/claude-haiku-5-5"]);
    expect(Object.keys(await sentTo(allowed)).sort()).toEqual([
      "claude-haiku-5-5",
      "deepseek-v4.1-flash",
    ]);
    expect(await allowed.allows("claude-haiku-5-5")).toBe(true);
    expect(await allowed.allows("gpt-6-luna")).toBe(false);
    // Allowed under the provider it is NOT sent to: not offered, so nothing runs it there.
    const wrong = gateway(["openai/claude-haiku-5-5"]);
    expect(Object.keys(await sentTo(wrong))).toEqual(["deepseek-v4.1-flash"]);
    expect((await wrong.choose({ model: "claude-haiku-5-5" })).model).toBe(
      "deepseek-v4.1-flash",
    );
    // An admin still allows from everything, each under its provider.
    expect(
      (await wrong.available()).models.map(
        (model) => `${model.provider}/${model.id}`,
      ),
    ).toContain("anthropic/claude-haiku-5-5");
  });

  test("a second listing that cannot be read changes nothing: every model stays on the deployment's provider", async () => {
    const catalogue = gateway(undefined, null);
    expect(await sentTo(catalogue)).toEqual({
      "deepseek-v4.1-flash": "openai",
      "claude-haiku-5-5": "openai",
      "gpt-6-luna": "openai",
    });
    expect(
      (await catalogue.choose({ model: "claude-haiku-5-5" })).provider,
    ).toBeUndefined();
  });
});

test("a deployment with one credential has one catalogue, unchanged", async () => {
  const one = createModelCatalogue({
    model: { provider: "openai", defaultModel: "gpt-5.5", pinned: true },
    apiKey: async () => "key",
    environment: {},
    fetch: fetcher({ "https://api.openai.com/v1/models": ids("gpt-5.5") }),
    capabilitiesUrl: null,
    log: () => {},
  });
  const catalogue = createModelCatalogues({
    provider: "openai",
    catalogue: one,
  });
  expect(await catalogue.read()).toEqual(await one.read());
  expect((await catalogue.read()).models[0]?.provider).toBeUndefined();
  expect(catalogue.providers).toEqual(["openai"]);
  expect(await catalogue.providerOf("anything")).toBe("openai");
});

describe("a run on the other provider's model", () => {
  const run = {
    threadId: "t",
    runId: "r",
    messages: [],
    tools: [],
    context: [],
  };
  const own = {
    provider: "openai" as const,
    defaultModel: "deepseek-v4.1-flash",
  };

  test("is sent to that provider", async () => {
    const model = await modelForRun(own, run as never, async () => ({
      model: "claude-haiku-5-5",
      provider: "anthropic",
      listed: true,
    }));
    expect(model).toMatchObject({
      provider: "anthropic",
      defaultModel: "claude-haiku-5-5",
    });
  });

  test("a plan's runs stay on its harness whatever a choice says", async () => {
    const plan = { ...own, plan: { provider: "chatgpt" } as never };
    const model = await modelForRun(plan, run as never, async () => ({
      model: "claude-haiku-5-5",
      provider: "anthropic",
      listed: true,
    }));
    expect(model.provider).toBe("openai");
  });

  test("is judged and recorded under that provider by the usage gate", async () => {
    expect(
      await builtInModelFor(
        {
          builtInModel: "openai/deepseek-v4.1-flash",
          pickedModel: async () => ({
            model: "claude-haiku-5-5",
            provider: "anthropic",
          }),
        },
        "person",
        "thread",
      ),
    ).toBe("anthropic/claude-haiku-5-5");
    expect(
      await builtInModelFor(
        {
          builtInModel: "openai/deepseek-v4.1-flash",
          pickedModel: async () => ({ model: "gpt-6-luna" }),
        },
        "person",
        "thread",
      ),
    ).toBe("openai/gpt-6-luna");
  });
});
