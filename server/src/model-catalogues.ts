/**
 * One model list over a deployment's two providers, and which provider each model is sent to.
 *
 * WHY. A deployment had one provider (`BOT_PROVIDER`), decided at boot, and every run was sent to
 * it in its format whatever model it named. So a Bot could have a model of its own only among that
 * provider's, and moving one Bot to Claude meant moving every Bot. Anthropic's models are asked in
 * Anthropic's format and nearly everything else in OpenAI's, and a gateway serves each format at
 * its own address, so the provider has to follow the model, per run.
 *
 * WHAT. The deployment's own provider stays the first: its catalogue is unchanged, and so is the
 * default. Where the deployment also holds a credential for the other provider, that one's listing
 * is read too, and the two are offered as one list. A deployment with one credential has one
 * catalogue and everything here passes straight through.
 *
 * WHICH PROVIDER A MODEL IS SENT TO. The one that lists it. A gateway lists every model it routes
 * at both of its addresses, so a model both list goes by who makes it: Anthropic's models to the
 * Anthropic address, every other to the OpenAI one, which is the format the rest of the industry
 * serves. Decided from the listings as they stand, never from a table of names.
 *
 * The allowlist is unchanged: an entry is `provider/model`, and a model is offered in a team when
 * the entry under the provider it is sent to is allowed.
 */
import type { RuntimeModel } from "./copilot";
import {
  type AvailableModels,
  chooseAmong,
  type ModelCatalogue,
  type ModelCatalogueReader,
  type ModelOption,
  modelVendor,
} from "./model-catalogue";

type Provider = RuntimeModel["provider"];

/** What the rest of the server reads models through: the catalogue, and who serves each model. */
export type ModelCatalogues = ModelCatalogueReader & {
  /** Every provider a run here can be sent to: the deployment's own first. */
  providers: readonly Provider[];
  /** The provider a model is sent to. The deployment's own for one nothing lists. */
  providerOf(id: string): Promise<Provider>;
};

type Provided = { provider: Provider; catalogue: ModelCatalogueReader };

/** The provider a model both providers list is sent to: its maker's, else OpenAI's format. */
function byMaker(id: string): Provider {
  return modelVendor(id) === "anthropic" ? "anthropic" : "openai";
}

export function createModelCatalogues(
  own: Provided,
  other?: Provided,
): ModelCatalogues {
  const first = own.catalogue;
  if (!other)
    return {
      ...first,
      providers: [own.provider],
      providerOf: async () => own.provider,
    };
  const second = other.catalogue;
  const theirProvider = other.provider;

  /**
   * Who each listed model is sent to, from both whole listings (before any allowlist: where a
   * model is sent does not depend on whether people may pick it).
   */
  async function routes(): Promise<(id: string) => Provider> {
    const [a, b] = await Promise.all([first.available(), second.available()]);
    const inFirst = new Set(a.models.map((model) => model.id));
    const inSecond = new Set(b.models.map((model) => model.id));
    return (id) => {
      if (!inSecond.has(id)) return own.provider;
      if (!inFirst.has(id)) return theirProvider;
      return byMaker(id);
    };
  }

  /** Both lists as one: each model once, under the provider it is sent to. */
  function merge(
    route: (id: string) => Provider,
    a: { models: ModelOption[]; default: string },
    b: { models: ModelOption[] },
  ): ModelOption[] {
    const tagged = (model: ModelOption): ModelOption => ({
      ...model,
      provider: route(model.id),
    });
    const mine = a.models
      // The default is always offered, on whichever provider it is sent to.
      .filter(
        (model) => model.id === a.default || route(model.id) === own.provider,
      )
      .map(tagged);
    const seen = new Set(mine.map((model) => model.id));
    const theirs = b.models
      .filter(
        (model) => !seen.has(model.id) && route(model.id) === theirProvider,
      )
      .map(tagged);
    return [...mine, ...theirs];
  }

  async function read(): Promise<ModelCatalogue> {
    const [route, a, b] = await Promise.all([
      routes(),
      first.read(),
      second.read(),
    ]);
    const models = merge(route, a, b);
    return { ...a, models, choosable: models.length > 1 };
  }

  async function available(): Promise<AvailableModels> {
    const [route, a, b] = await Promise.all([
      routes(),
      first.available(),
      second.available(),
    ]);
    return { ...a, models: merge(route, a, b) };
  }

  return {
    source: first.source,
    read,
    available,
    async choose(saved, atLeast) {
      // Whether a listing was read is the deployment's own provider's to say: the default is its.
      const { listed } = await first.choose(null);
      const choice = chooseAmong(await read(), listed, saved, atLeast);
      // Said only where it differs, so a run on the deployment's provider is as it always was.
      if (choice.provider !== own.provider) return choice;
      const { provider: _own, ...rest } = choice;
      return rest;
    },
    async refresh() {
      await Promise.all([first.refresh(), second.refresh()]);
    },
    async allows(id: string) {
      return (await read()).models.some((model) => model.id === id);
    },
    async effortsFor(id: string) {
      return (
        (await read()).models.find((model) => model.id === id)?.efforts ?? []
      );
    },
    start() {
      const stops = [first.start(), second.start()];
      return () => {
        for (const stop of stops) stop();
      };
    },
    providers: [own.provider, theirProvider],
    providerOf: async (id: string) => (await routes())(id),
  };
}
