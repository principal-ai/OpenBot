/**
 * The model one Bot answers on when nobody picked one for the conversation.
 *
 * Kept in the Bot's stored configuration as `model`, by the id the deployment's provider lists it
 * under, and set on the Bot's own page by somebody who may manage it. A run takes the first of
 * these that can be used: the model the person picked for the conversation, this one, the
 * deployment's default (`channels/model-choice.ts`). So a Bot that answers people can sit on a
 * lighter model than one that works alone, under one provider and one credential.
 *
 * Only a model the catalogue offers is used. One it no longer offers (an admin withdrew it, the
 * provider retired it, the deployment moved to another provider) is kept and passed over, as a
 * person's pick is, so the Bot runs on the default until it is offered again.
 */

/** The most characters a model id may hold. Providers' ids are far shorter. */
export const BOT_MODEL_MAX = 200;

/** The Bot's own model out of its stored configuration, or undefined when it has none. */
export function botModelOf(configuration: unknown): string | undefined {
  if (!configuration || typeof configuration !== "object") return undefined;
  const model = (configuration as Record<string, unknown>).model;
  if (typeof model !== "string") return undefined;
  const trimmed = model.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}
