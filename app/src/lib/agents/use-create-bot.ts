import { useMutation } from "@tanstack/react-query";
import type { CreatedBot } from "@/components/agents/proposed-bot";
import { type AgentFormValues, agentInputFrom } from "@/lib/agents/form";
import { createAgentMutationOptions } from "@/lib/agents/mutations";
import { grantPlugin, invalidatePlugins } from "@/lib/plugins/mutations";
import { queryClient } from "@/query-client";

/**
 * Creates a Bot the way a person's own click does, and puts the agreed skills on it.
 *
 * Shared by every card that ends in a Bot: the one a Bot writes in a conversation, and the one a
 * token's proposal arrives as. Both go through `POST /api/agents`, so ownership, refusals and the
 * audit row are the existing ones.
 */
export function useCreateBot() {
  const createAgent = useMutation(createAgentMutationOptions(queryClient));
  return async (
    values: AgentFormValues,
    chosen: string[],
  ): Promise<CreatedBot> => {
    /*
     * TWO CALLS, AND THE SECOND ONE IS PER SKILL. `POST /api/agents` makes the coworker
     * and `POST /api/plugins/grants` puts a skill on it, which is how the profile screen
     * does both — so ownership, refusal and the audit rows are the existing ones rather
     * than a third path that has to be kept in step with them.
     *
     * The cost is that the pair is not atomic: a grant that fails after the coworker
     * exists leaves it with fewer skills than were agreed. Rather than roll the coworker
     * back — which would delete something the person just watched being made, over a
     * skill they can add in two clicks — each failure is collected and reported, and the
     * card says which ones did not land.
     */
    const agent = await createAgent.mutateAsync(agentInputFrom(values));
    const outcome: CreatedBot = {
      agentId: agent.id,
      failed: [],
      granted: [],
      name: agent.name,
    };
    for (const slug of chosen) {
      try {
        await grantPlugin({
          agentId: agent.id,
          kind: "skill",
          ref: slug,
        });
        outcome.granted.push(slug);
      } catch {
        outcome.failed.push(slug);
      }
    }
    /*
     * Once at the end rather than between every pair, matching `grantPlugin`'s own note.
     *
     * AND UNCONDITIONALLY, BECAUSE A GRANT THAT THREW IS NOT A GRANT THAT DID NOT HAPPEN.
     * `POST /api/plugins/grants` upserts the row and THEN files the trail entry, with no
     * catch over either, so an audit insert that fails answers 500 for a grant that is
     * recorded — see `invalidatePlugins`, which spells this out for the whole surface.
     * Gating the refetch on `granted.length` meant the one run where every grant "failed"
     * was the one run that refetched nothing, leaving the screens asserting a Bot has no
     * skills while the deployment holds rows saying it has them.
     */
    invalidatePlugins(queryClient);
    return outcome;
  };
}
