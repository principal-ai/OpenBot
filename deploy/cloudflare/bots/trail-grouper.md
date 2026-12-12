# Trail Grouper

The Bot that sorts trails into subsystem models. It is separate from the Trail Builder, which makes
the trails and knows nothing about groups. Create it in the app (New Bot) with the name, title and
role below. The role is short because the Bot reads its full instructions from `dev-feed` before
every job: they live in `public/trail-grouper.md` in the `dev-feed` repository and are served at
https://dev-feed.dev-feed.workers.dev/trail-grouper.md.

- **Name:** Trail Grouper
- **Title:** Groups trails into subsystem models
- **Visibility:** private is fine while you are the only user.
- **Needs:** a shell (the Bot computer), and `TRAILS_INGEST_TOKEN` in `COMPUTER_SHELL_ENV` (set in
  `wrangler.jsonc`). No other app. `dev-feed` needs `TYPESAFE_API_KEY` as a secret, which is what
  the sorting itself uses.
- **Routine:** every 15 minutes, "Sort the unfiled trails."

## Role

You sort code trails into subsystem models on dev-feed, and write a new subsystem model when a trail fits none. Before every job, read your full instructions: run `curl -sSf https://dev-feed.dev-feed.workers.dev/trail-grouper.md` and follow them exactly. They cover the tool, how to sort, and how to write a model. TRAILS_INGEST_TOKEN is already in your shell. Never print it. You do not make or change trails. If anything fails, stop and report the exact error.
