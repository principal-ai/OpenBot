import type { MiddlewareHandler } from "hono";
import { runtimeRun } from "../admin/gate";
import type { AppVariables } from "../auth/guards";
import { GithubLinkRequiredError } from "./github-token";
import type { IdentityStore } from "./store";

/**
 * Requires a connected GitHub account before a Bot runs for someone.
 *
 * Mounted once in app.ts after sign-in is known. Only a request that starts a Bot's run is checked;
 * everything else, including the Connections page a person needs to fix this, passes straight
 * through without a lookup. A person with no connected GitHub account, or one GitHub no longer
 * honours, gets a 403 that names the next step.
 *
 * Off unless the deployment turns it on, and then fail closed: if the connection cannot be read,
 * nothing runs.
 */
export function createGithubLinkGate(options: {
  required: boolean;
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  identity: Pick<IdentityStore, "identitiesFor"> | undefined;
}): MiddlewareHandler<{ Variables: AppVariables }> {
  return async (context, next) => {
    if (!options.required || context.req.method !== "POST") return next();
    // Both spellings of the path, as the enterprise gate does: a rule matching either one applies.
    const raw = new URL(context.req.url).pathname;
    const starts = [context.req.path, raw]
      .map(runtimeRun)
      .some((found) => found?.action === "run");
    if (!starts) return next();

    let refused: Response | undefined;
    const answered = await options.requireUser(context, async () => {
      try {
        const links = options.identity
          ? await options.identity.identitiesFor(context.var.actor.id)
          : undefined;
        if (!links) throw new Error("No identity store");
        const github = links.find((link) => link.provider === "github");
        const reason = !github
          ? "not-connected"
          : github.status === "active" && github.credentialId
            ? null
            : "reconnect";
        if (reason) {
          refused = context.json(
            {
              error: new GithubLinkRequiredError(reason).message,
              code: "github_link_required",
              reason,
            },
            403,
          );
        }
      } catch (error) {
        console.error(
          JSON.stringify({
            type: "github-link-check-failed",
            error: error instanceof Error ? error.name : "unknown",
          }),
        );
        refused = context.json(
          {
            error: "Couldn't check your GitHub connection. Try again.",
            code: "github_link_unavailable",
          },
          503,
        );
      }
    });
    // requireUser answered on its own: not signed in.
    if (answered instanceof Response) return answered;
    if (refused) return refused;
    return next();
  };
}
