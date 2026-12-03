import { Container, getContainer } from "@cloudflare/containers";

// Secrets are set with `wrangler secret put <NAME>` and are forwarded to the container as env.
const SECRET_NAMES = [
  "DATABASE_URL",
  "KEY_ENCRYPTION_KEY",
  "BETTER_AUTH_SECRET",
  "GOOGLE_OAUTH_CLIENT_SECRET",
  "GITHUB_APP_CLIENT_ID",
  "GITHUB_APP_CLIENT_SECRET",
  "OPENAI_API_KEY",
] as const;

// Plain settings from `vars` in wrangler.jsonc.
const VAR_NAMES = [
  "OPENBOT_RUNTIME_MODE",
  "INITIAL_ADMIN_EMAILS",
  "GOOGLE_OAUTH_CLIENT_ID",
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
  DIAG?: string;
  ADMIN_TOKEN?: string;
  SLEEP_AFTER?: string;
} & Partial<
  Record<(typeof SECRET_NAMES)[number] | (typeof VAR_NAMES)[number], string>
>;

// DIAG=1 swaps the entrypoint for a tiny report server on port 3002. It starts the real server in the
// background and serves its output, the listening sockets and the VM's memory and network, which is
// the only way to see inside a container that never opens its port. Off by default.
const DIAG_SCRIPT = `cd /app/server && export HOME=/home/apiuser && (/command/s6-setuidgid apiuser /usr/local/bin/bun src/index.ts > /tmp/server.log 2>&1 &) ; exec /usr/local/bin/bun -e 'const r=async c=>{try{return await Bun.$\`sh -c \${c}\`.nothrow().text()}catch(e){return String(e)}};Bun.serve({port:3002,hostname:"0.0.0.0",async fetch(){return new Response([await r("tail -60 /tmp/server.log"),await r("cat /proc/net/tcp /proc/net/tcp6 2>&1 | head -20"),await r("cat /proc/net/dev; ip -br a 2>&1"),await r("ps aux | head -12; free -m; df -h / | tail -2; uname -a; id")].join("\\n----\\n"))}})'`;

export class OpenBot extends Container<Env> {
  // The OpenBot server listens on 3001. The browser port (4100) is off and never exposed.
  defaultPort = 3001;
  // The container sleeps after this long with no requests. Open connections may or may not count as
  // activity: that is one of the things this deployment exists to find out.
  sleepAfter = "30m";
  // Start the server directly instead of through the image's s6 supervisor (`/init`). s6 insists on
  // being PID 1, and a Cloudflare container is a microVM that may not give it that, so the port never
  // opens. Migrations, the embedded Postgres and the browser are all off here, so s6 has nothing to
  // supervise. This is what its `api` service runs.
  entrypoint = [
    "sh",
    "-c",
    "cd /app/server && export HOME=/home/apiuser && exec /command/s6-setuidgid apiuser /usr/local/bin/bun src/index.ts",
  ];

  constructor(ctx: ConstructorParameters<typeof Container>[0], env: Env) {
    super(ctx, env);
    if (env.SLEEP_AFTER) this.sleepAfter = env.SLEEP_AFTER;
    if (env.DIAG === "1") {
      this.defaultPort = 3002;
      this.entrypoint = ["sh", "-c", DIAG_SCRIPT];
    }
    const vars: Record<string, string> = {};
    for (const name of [...SECRET_NAMES, ...VAR_NAMES]) {
      const value = env[name];
      if (value) vars[name] = value;
    }
    this.envVars = vars;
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
      ports: env.DIAG === "1" ? 3002 : 3001,
      cancellationOptions: {
        instanceGetTimeoutMS: 180_000,
        portReadyTimeoutMS: 300_000,
        waitInterval: 1_000,
      },
    });
    return container.fetch(request);
  },
};
