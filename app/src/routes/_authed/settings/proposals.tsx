import { createFileRoute } from "@tanstack/react-router";
import { PageShell } from "@/components/layout/page-shell";
import { TokenProposals } from "@/components/settings/token-proposals";

export const Route = createFileRoute("/_authed/settings/proposals")({
  component: ProposalsPage,
});

/** What a script or another agent has asked your Bots to create or change, waiting for your answer. */
function ProposalsPage() {
  return (
    <PageShell
      description="Changes a script or another agent has asked for. Nothing happens until you press Create or Save."
      title="Proposals"
    >
      <TokenProposals />
    </PageShell>
  );
}
