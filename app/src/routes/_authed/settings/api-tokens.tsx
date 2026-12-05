import { createFileRoute } from "@tanstack/react-router";
import { PageShell } from "@/components/layout/page-shell";
import { ApiTokens } from "@/components/settings/api-tokens";
import { ConnectedApps } from "@/components/settings/connected-apps";
import { TokenProposals } from "@/components/settings/token-proposals";

export const Route = createFileRoute("/_authed/settings/api-tokens")({
  component: ApiTokensPage,
});

/** The tokens a script or another agent uses to talk to your Bots as you. */
function ApiTokensPage() {
  return (
    <PageShell
      description="Let a script or another agent talk to your Bots as you. A token reaches only the Bots you choose, and only their conversations."
      title="API tokens"
    >
      <TokenProposals />
      <ApiTokens />
      <ConnectedApps />
    </PageShell>
  );
}
