# Principal AI on Cloudflare

A Worker in front of one Cloudflare Container that runs the Principal AI image in SSE mode, with no
CopilotKit Intelligence and no Chromium. The database is external because a container's disk does
not survive sleep.

## Secrets

Set each with `npx wrangler secret put NAME` from this folder (or in the dashboard):

| Name | What |
|---|---|
| `DATABASE_URL` | Postgres with pgvector (Neon works). |
| `KEY_ENCRYPTION_KEY` | `openssl rand -base64 32`. Losing it makes the vault unreadable. |
| `BETTER_AUTH_SECRET` | `openssl rand -base64 32`. |
| `GOOGLE_OAUTH_CLIENT_SECRET` | Google sign-in. The client id and `INITIAL_ADMIN_EMAILS` are in `vars`. |
| `GITHUB_APP_CLIENT_SECRET` | The GitHub App for linking accounts. Its client id is in `vars`. |
| `OPENAI_API_KEY` | An opencode Zen key, for its OpenAI-compatible endpoint (`OPENAI_BASE_URL` in `vars`), where the default model and every model that is not Claude runs. |
| `ANTHROPIC_API_KEY` | The same opencode Zen key, for its Anthropic endpoint (`ANTHROPIC_BASE_URL` in `vars`), where the Claude models run. With both set, a Bot can be given a model from either. |
| `OAUTH_REVIEW_PASSWORD` | Optional. The password an app store's reviewer signs in with, at least 20 characters. Needs `OAUTH_REVIEW_EMAIL` and `OAUTH_REVIEW_AGENT_IDS` in `vars`; see `.env.example`. |
| `MACHINE_ACCOUNT_TOKEN` | Optional. The token a public page's chat uses, as an account of its own: `echo "obt_$(openssl rand -base64 32 \| tr '+/' '-_' \| tr -d '=')"`. Needs `MACHINE_ACCOUNT_AGENT_IDS` in `vars`; see `.env.example`. |
| `HANDOVER_SECRET` | Optional. Shared with the one site that hands over people it signed in, at least 32 characters: `openssl rand -base64 48`. Needs `HANDOVER_ISSUER` and `HANDOVER_AGENT_IDS` in `vars`. With any of the three missing the handover is off. |
| `BOT_READER_KEY` | Optional. The key another site reads Bots' instructions and tools with: `echo "obr_$(openssl rand -base64 32 \| tr '+/' '-_' \| tr -d '=')"`. Needs `BOT_READER_AGENT_IDS` in `vars`; see `.env.example`. |
| `INTERNAL_PAGES_MCP_TOKEN` | Optional. The internal site's `MCP_TOKEN`, the same value, so the hosted `/mcp` can pass on that site's request tools. Needs `INTERNAL_PAGES_MCP_URL` and `INTERNAL_PAGES_EMAILS` in `vars`: only those addresses are offered the tools. Without it they are off. A Bot's server at that address that was given a key is reached with this one too, so replacing the key is this secret and the site's, and nothing in the app. |

## Deploy

    npm install
    npx wrangler deploy

A deploy that changes a setting in `vars` or a secret restarts the container on the next request,
so it takes effect without a new image. A conversation or routine run in progress then is cut off.

The first deploy builds the image from `../../Dockerfile` for linux/amd64 and pushes it. `SLEEP_AFTER`
in `wrangler.jsonc` sets how long the container stays awake with no requests.

The public URL (`BETTER_AUTH_URL`, `OPENBOT_PUBLIC_URL`, `TRUSTED_ORIGINS`) is set in `vars`. Register
`<URL>/api/auth/callback/google` with Google and `<URL>/api/identity/github/callback` with the GitHub App.

## Neon

- Use the **unpooled** connection string (`DATABASE_URL_UNPOOLED` in `.env.local`, from `neon env pull`).
  The pooled one goes through PgBouncer, which breaks `LISTEN`/`NOTIFY`.
- Bun's database client does not send SNI, so Neon refuses it with "Endpoint ID is not specified".
  Append `?options=endpoint%3D<endpoint-id>` (or `&options=…` if the URL already has a query), where
  the endpoint id is the first part of the host, like `ep-long-morning-bdjz5i2b`. The `DATABASE_URL`
  secret must carry this.
- With an external database the image does **not** run migrations. Run them from a checkout before
  deploying a new version:

      cd server && DATABASE_URL="<unpooled url>" bun scripts/migrate.ts

- pgvector is not needed: no table uses it today.
