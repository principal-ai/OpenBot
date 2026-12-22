import { Container, getContainer } from "@cloudflare/containers";

// Secrets are set with `wrangler secret put <NAME>` and are forwarded to the container as env.
const SECRET_NAMES = [
  "DATABASE_URL",
  "KEY_ENCRYPTION_KEY",
  "BETTER_AUTH_SECRET",
  "GOOGLE_OAUTH_CLIENT_SECRET",
  "GITHUB_APP_CLIENT_SECRET",
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "TRAILS_INGEST_TOKEN",
  "INTERNAL_PAGES_MCP_TOKEN",
  "WORKER_SHARED_SECRET",
  "OAUTH_REVIEW_PASSWORD",
  "MACHINE_ACCOUNT_TOKEN",
  "HANDOVER_SECRET",
  "BOT_READER_KEY",
] as const;

// Plain settings from `vars` in wrangler.jsonc.
const VAR_NAMES = [
  "OPENBOT_RUNTIME_MODE",
  "INITIAL_ADMIN_EMAILS",
  "GOOGLE_OAUTH_CLIENT_ID",
  "GITHUB_APP_CLIENT_ID",
  "OPENBOT_SSE_RETENTION_DAYS",
  "EMBEDDED_COMPUTER",
  "EMBEDDED_POSTGRES",
  "NODE_ENV",
  "OPENAI_BASE_URL",
  "ANTHROPIC_BASE_URL",
  "BOT_PROVIDER",
  "BOT_MODEL",
  "BETTER_AUTH_URL",
  "OPENBOT_PUBLIC_URL",
  "TRUSTED_ORIGINS",
  "COMPUTER_SHELL_ENV",
  "SERVER_INTERNAL_URL",
  "TRAILS_MCP_URL",
  "TRAILS_FORWARD_BOTS",
  "TRAILS_FORWARD_EVENTS",
  "TRAILS_OUTLINE_BOT",
  "INTERNAL_PAGES_MCP_URL",
  "INTERNAL_PAGES_EMAILS",
  "OAUTH_REVIEW_EMAIL",
  "OAUTH_REVIEW_AGENT_IDS",
  "OAUTH_REVIEW_MESSAGES_PER_DAY",
  "MACHINE_ACCOUNT_AGENT_IDS",
  "HANDOVER_ISSUER",
  "HANDOVER_AGENT_IDS",
  "HANDOVER_NAME",
  "BOT_READER_AGENT_IDS",
] as const;

type Env = {
  OPENBOT: DurableObjectNamespace<OpenBot>;
  ADMIN_TOKEN?: string;
} & Partial<
  Record<(typeof SECRET_NAMES)[number] | (typeof VAR_NAMES)[number], string>
>;

function containerEnv(env: Env): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const name of [...SECRET_NAMES, ...VAR_NAMES]) {
    const value = env[name];
    if (value) vars[name] = value;
  }
  return vars;
}

export class OpenBot extends Container<Env> {
  // The Principal AI server listens on 3001. The browser port (4100) is off and never exposed.
  defaultPort = 3001;
  // The container sleeps after this long with no requests. Open connections may or may not count as
  // activity: that is one of the things this deployment exists to find out.
  sleepAfter = "30m";
  /**
   * Stop the container when the settings it was started with are no longer the deployment's.
   *
   * A container reads its environment once, when it starts, and the routines wake-up keeps it from
   * ever sleeping. So a deploy that changed only a setting or a secret, and not the image, left the
   * old container answering on the old settings until somebody called `/__destroy`. Given a
   * fingerprint of the current settings, this destroys a container started on any other, and the
   * start that follows gives the next one the current ones.
   *
   * The fingerprint is recorded before the container is destroyed, so a second request arriving
   * meanwhile finds it current and waits for the start, rather than destroying it again.
   */
  async restartOnChangedSettings(fingerprint: string): Promise<boolean> {
    const started = await this.ctx.storage.get<string>("settings");
    if (started === fingerprint) return false;
    await this.ctx.storage.put("settings", fingerprint);
    await this.destroy();
    console.log("openbot container stopped for changed settings");
    return true;
  }

  override onStart() {
    console.log("openbot container started");
  }

  override onStop() {
    console.log("openbot container stopped");
  }

  override onError(error: unknown) {
    console.error("openbot container error", error);
  }
}

// A cold start pulls a large image, which takes far longer than the library's default wait
// (about 30 seconds). Waiting here keeps the first visit from failing with a 500. When the
// container is already running this returns at once.
/** A SHA-256 of the names and values the container is started with. Never the values themselves. */
async function settingsFingerprint(env: Env): Promise<string> {
  const settings = JSON.stringify(
    Object.entries(containerEnv(env)).sort(([a], [b]) => a.localeCompare(b)),
  );
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(settings),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

async function wake(container: DurableObjectStub<OpenBot>, env: Env) {
  /*
   * A container started before a setting or a secret changed is replaced by one that has it.
   *
   * Never allowed to fail the request. A Durable Object still running the code of an earlier
   * deploy has no such method and answers with an error; it is left running on its old settings
   * until it is next created, which is what happened before this existed.
   */
  try {
    await container.restartOnChangedSettings(await settingsFingerprint(env));
  } catch (error) {
    console.error("openbot settings check skipped", error);
  }
  await container.startAndWaitForPorts({
    ports: 3001,
    // Read at start time, because a running Durable Object keeps whatever it read when it was
    // created, which is how an old setting survives a deploy.
    startOptions: { envVars: containerEnv(env) },
    cancellationOptions: {
      instanceGetTimeoutMS: 180_000,
      portReadyTimeoutMS: 300_000,
      waitInterval: 1_000,
    },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    // One container for everyone. The Principal AI server does its own sign-in.
    const container = getContainer(env.OPENBOT, "primary");
    // Admin only (needs the x-admin-token header): stop the container so the next request starts a fresh one with current settings.
    if (
      new URL(request.url).pathname === "/__destroy" &&
      env.ADMIN_TOKEN &&
      request.headers.get("x-admin-token") === env.ADMIN_TOKEN
    ) {
      await container.destroy();
      return new Response("container destroyed\n");
    }
    await wake(container, env);
    return container.fetch(request);
  },
  // Every 15 minutes, the shortest a routine can repeat. The container sleeps when idle, and a
  // sleeping container sweeps nothing, so this wakes it and the routines sweep inside it does the rest.
  async scheduled(_event: ScheduledController, env: Env): Promise<void> {
    const container = getContainer(env.OPENBOT, "primary");
    await wake(container, env);
    await container.fetch(new Request("http://container/health"));
  },
};
