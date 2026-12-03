import { Container, getContainer } from "@cloudflare/containers";

// Secrets are set with `wrangler secret put <NAME>` and are forwarded to the container as env.
const SECRET_NAMES = [
  "DATABASE_URL",
  "KEY_ENCRYPTION_KEY",
  "BETTER_AUTH_SECRET",
  "GOOGLE_OAUTH_CLIENT_SECRET",
  "GITHUB_APP_CLIENT_SECRET",
  "OPENAI_API_KEY",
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
  "BETTER_AUTH_URL",
  "OPENBOT_PUBLIC_URL",
  "TRUSTED_ORIGINS",
] as const;

type Env = {
  OPENBOT: DurableObjectNamespace<OpenBot>;
  ADMIN_TOKEN?: string;
} & Partial<
  Record<(typeof SECRET_NAMES)[number] | (typeof VAR_NAMES)[number], string>
>;

// Start the server directly, as the image's `api` service does. Migrations, the embedded Postgres and
// the browser are all off here, so there is nothing for the s6 supervisor to run.
const ENTRYPOINT = [
  "sh",
  "-c",
  "cd /app/server && export HOME=/home/apiuser && exec /command/s6-setuidgid apiuser /usr/local/bin/bun src/index.ts",
];

function containerEnv(env: Env): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const name of [...SECRET_NAMES, ...VAR_NAMES]) {
    const value = env[name];
    if (value) vars[name] = value;
  }
  return vars;
}

export class OpenBot extends Container<Env> {
  // The OpenBot server listens on 3001. The browser port (4100) is off and never exposed.
  defaultPort = 3001;
  // The container sleeps after this long with no requests. Open connections may or may not count as
  // activity: that is one of the things this deployment exists to find out.
  sleepAfter = "30m";
  entrypoint = ENTRYPOINT;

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

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    // One container for everyone. The OpenBot server does its own sign-in.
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
    // A cold start pulls a large image, which takes far longer than the library's default wait
    // (about 30 seconds). Waiting here keeps the first visit from failing with a 500. When the
    // container is already running this returns at once.
    await container.startAndWaitForPorts({
      ports: 3001,
      // Read at start time, because a running Durable Object keeps whatever it read when it was
      // created, which is how an old setting survives a deploy.
      startOptions: { envVars: containerEnv(env), entrypoint: ENTRYPOINT },
      cancellationOptions: {
        instanceGetTimeoutMS: 180_000,
        portReadyTimeoutMS: 300_000,
        waitInterval: 1_000,
      },
    });
    return container.fetch(request);
  },
};
