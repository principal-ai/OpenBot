export type AgentVisibility = "public" | "private";

/** The most characters "What it does" may hold. It is shown to people and read on every routing. */
export const ROLE_DESCRIPTION_MAX = 1000;

/**
 * The most characters a Bot's instructions may hold.
 *
 * Far more than {@link ROLE_DESCRIPTION_MAX} because only the Bot reads them: they are not shown on
 * its profile and are not in the routing prompt, so their length costs the one Bot they belong to.
 */
export const BOT_INSTRUCTIONS_MAX = 20_000;

export type AgentActor = {
  id: string;
  role: "admin" | "user";
};

export type AgentProfile = {
  id: string;
  name: string;
  title: string;
  roleDescription: string;
  avatarSeed: string;
  visibility: AgentVisibility;
  ownerUserId: string | null;
  systemOwned: boolean;
  hidden: boolean;
  pinned: boolean;
  /** An administrator assigned this Team Bot to this person; it stays in their sidebar. */
  assignedToMe?: boolean;
  deletedAt: Date | null;
  /** Where this coworker runs. Null for the Bot in the box. */
  endpoint: string | null;
  /** Whether a key is set for it. Never the key. */
  hasAuth: boolean;
  /**
   * Whether this agent holds a credential for calling tools back.
   *
   * A boolean, never the token: the token exists in a readable form once, in the response that issued
   * it. A surface only needs to know whether to offer "generate" or "rotate".
   */
  hasCallbackToken: boolean;
  /**
   * Whether its owner asked for it to have a computer of its own rather than share theirs.
   *
   * What was asked for, not what happens: an administrator can withdraw "Isolated Bots" from the
   * owner, and then the Bot runs on the shared computer while this stays true, so that giving the
   * switch back restores it. `agents/isolation.ts` decides whether it is in effect now.
   */
  isolated: boolean;
  /**
   * Whether it is given the browser on its computer. Off, it keeps its files and shell and is not
   * offered a page to open, read or act on. See `agent_profiles.browser`.
   */
  browser: boolean;
  /**
   * Set on the one Bot its owner is always talking to, and left off every other. See
   * `agent_profiles.principal`.
   */
  principal?: true;
  /**
   * What the Bot is told, kept apart from `roleDescription`, which says what it does.
   *
   * A Bot a person made is told what it does and then these, when it has any: null means it runs on
   * its role description alone. The personal starter always has them, since the package writes a
   * `system_prompt` for the model and a `role_description` for the person. A package's own Bot
   * keeps its prompt to itself and answers null.
   *
   * Only somebody who may manage the Bot is sent them (`agentDto`).
   */
  instructions?: string | null;
  /**
   * The model this Bot answers on when the person talking to it has picked none, by the id the
   * deployment's provider lists it under. Null: the deployment's default. Only for a Bot whose
   * model is this deployment's to decide (`runsOnOpenBotModel`); any other picks its own.
   */
  model?: string | null;
  /**
   * What runs it, by the name a person reads ("LangChain", "Principal AI"), or absent when
   * Principal AI doesn't know, such as an agent connected by address with no framework named. Read from
   * what runs it, never its subtitle (`frameworkOf`).
   */
  framework?: string;
};

export type CreateAgentInput = Pick<
  AgentProfile,
  "name" | "title" | "roleDescription" | "visibility"
> & {
  /**
   * The AG-UI endpoint this Bot runs on, or undefined for the one in the box.
   *
   * This field is the AG-UI endpoint for a customer-provided agent. Without it the Bot runs on the
   * built-in endpoint.
   */
  endpoint?: string;
  /**
   * A key this agent sits behind, if any.
   *
   * Write-only. It goes to the vault and is never read back to a person: the edit form shows that a
   * key is set, not what it is. Absent on an update means "leave whatever is there alone", which is
   * why it is optional rather than defaulting to empty; a blank field must not drop a key.
   */
  auth?: { header: string; value: string };
  /**
   * Whether this Bot gets a computer of its own.
   *
   * Optional for the reason `auth` is: absent on an update leaves it as it is, so an edit to a
   * Bot's name never moves it between computers, and absent on a create means no. True needs the
   * "Isolated Bots" switch for whoever sends it; false is always allowed.
   */
  isolated?: boolean;
  /**
   * Whether this Bot is given the browser on its computer. Absent on an update leaves it as it is,
   * and absent on a create means yes, as every Bot had one before this could be said.
   */
  browser?: boolean;
  /**
   * The Bot's instructions, kept apart from what it does. Absent leaves them as they are. Empty
   * removes them, and the Bot runs on its role description alone; the personal starter is the
   * exception, since its instructions are what it works from (`InstructionsRequiredError`).
   */
  instructions?: string;
  /**
   * The model the Bot answers on when nobody picked one for the conversation. Absent leaves it as
   * it is, and empty removes it, so the Bot runs on the deployment's default again. Read on an
   * edit only: a new Bot starts on the default.
   */
  model?: string;
  /**
   * The framework a person named for an agent they run themselves, by its id in
   * `shared/harnesses.json`. Read at creation only, and kept in its configuration so the Bot is told
   * what runs it whatever its subtitle says (`frameworkOf`).
   */
  harness?: string;
};
