import { z } from "zod";
import type { AgentProfile } from "./queries";

/**
 * Browser-side coworker form contract. Limits match the server parser so validation errors can be
 * shown next to fields before submit.
 */
/** The most characters "What it does" may hold. Shown on the card that proposes a Bot. */
export const ROLE_DESCRIPTION_MAX = 1000;
/**
 * The most characters a Bot's instructions may hold. Far more than what it does, because only the
 * Bot reads them: they are not on its page for other people and are not read to choose a Bot.
 */
export const INSTRUCTIONS_MAX = 20_000;
/** `INSTRUCTIONS_MAX` as a person reads it. */
export const INSTRUCTIONS_MAX_SHOWN = INSTRUCTIONS_MAX.toLocaleString("en-US");

export const agentFormSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Name is required.")
    .max(80, "Name must be 80 characters or fewer."),
  title: z.string().trim().max(120, "Title must be 120 characters or fewer."),
  roleDescription: z
    .string()
    .trim()
    .min(1, "A description of what it does is required.")
    .max(
      ROLE_DESCRIPTION_MAX,
      `What it does must be ${ROLE_DESCRIPTION_MAX} characters or fewer.`,
    ),
  visibility: z.enum(["public", "private"]),
  /**
   * The AG-UI endpoint this coworker runs on. Empty means the Bot in the box.
   *
   * Only URL shape is checked here; deployment allow/deny rules are server-side.
   */
  endpoint: z
    .string()
    .trim()
    .refine(
      (value) => value === "" || /^https?:\/\/\S+$/.test(value),
      "Enter a web address starting with http:// or https://.",
    ),
  /**
   * A key the agent sits behind. WRITE-ONLY: it is never sent back from the server, so this field is
   * always empty when editing, and leaving it empty keeps whatever key is already set.
   */
  authValue: z.string(),
  /**
   * A computer of its own. Optional because only the New Bot sheet and the Setup row ask it: every
   * other form leaves it out, and the server reads absent as "leave it as it is".
   */
  isolated: z.boolean().optional(),
  /** Whether the Bot is given the browser on its computer. Absent leaves it as it is. */
  browser: z.boolean().optional(),
  /**
   * What the Bot is told beyond what it does. Absent leaves them as they are, and empty removes
   * them: the server refuses that for the starter Bot, which works from them.
   */
  instructions: z
    .string()
    .trim()
    .max(
      INSTRUCTIONS_MAX,
      `Instructions must be ${INSTRUCTIONS_MAX_SHOWN} characters or fewer.`,
    )
    .optional(),
  /**
   * The model the Bot answers on when nobody picked one for the conversation, by its id. Absent
   * leaves it as it is, and empty puts the Bot back on the deployment's default.
   */
  model: z.string().trim().optional(),
});

export type AgentFormValues = z.infer<typeof agentFormSchema>;

export const emptyAgentForm: AgentFormValues = {
  name: "",
  title: "",
  roleDescription: "",
  visibility: "private",
  endpoint: "",
  authValue: "",
};

/** Convert form values to API input; omit an empty key so editing preserves the current credential. */
export function agentInputFrom(values: AgentFormValues) {
  return {
    name: values.name,
    title: values.title,
    roleDescription: values.roleDescription,
    visibility: values.visibility,
    endpoint: values.endpoint,
    ...(values.authValue.trim()
      ? { auth: { header: "Authorization", value: values.authValue.trim() } }
      : {}),
    ...(values.isolated === undefined ? {} : { isolated: values.isolated }),
    ...(values.browser === undefined ? {} : { browser: values.browser }),
    ...(values.instructions === undefined
      ? {}
      : { instructions: values.instructions }),
    ...(values.model === undefined ? {} : { model: values.model }),
  };
}

/**
 * The full update body for changing one or two fields of a Bot.
 *
 * The update endpoint takes the whole profile, so unchanged fields ride along as stored. Not a
 * built-in Bot's endpoint: that is the managed Bot's own address, which nobody typed, and the route
 * checks any endpoint it is sent as one somebody did — on a deployment whose Bot is on localhost it
 * refused every edit. Empty leaves the stored one where it is, and the empty key keeps the current
 * one.
 */
export function profileUpdateInput(
  profile: AgentProfile,
  patch: Partial<AgentFormValues>,
) {
  return agentInputFrom({
    name: profile.name,
    title: profile.title,
    roleDescription: profile.roleDescription,
    visibility: profile.visibility,
    endpoint: profile.builtIn ? "" : (profile.endpoint ?? ""),
    authValue: "",
    ...patch,
  });
}
