import {
  mutationOptions,
  type QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import { client } from "@/lib/client";

/** What a token has asked you to create or change, as the server lists it. */
export type TokenProposal =
  | {
      id: string;
      kind: "bot";
      payload: {
        name: string;
        title?: string;
        roleDescription: string;
        skills?: string[];
        servers?: { title: string; url: string; tools?: string[] }[];
      };
      createdAt: string;
    }
  | {
      id: string;
      kind: "mcp_server";
      payload: { title: string; url: string };
      createdAt: string;
    }
  | {
      id: string;
      /** New instructions for a Bot that exists. */
      kind: "bot_edit";
      payload: { agentId: string; roleDescription: string };
      createdAt: string;
    };

const PATH = "/api/delivery/proposals";
export const proposalKeys = { all: ["token-proposals"] as const };

/** Polled, so an ask filed while this page is open shows up without a reload. */
export const proposalsQueryOptions = () =>
  queryOptions({
    queryKey: proposalKeys.all,
    refetchInterval: 15_000,
    queryFn: async (): Promise<TokenProposal[]> =>
      (
        (await (
          await client(PATH, {
            fallback: "Couldn't load what is waiting for you.",
          })
        ).json()) as { proposals: TokenProposal[] }
      ).proposals,
  });

export function resolveProposalMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (input: {
      id: string;
      status: "approved" | "declined";
      result: Record<string, unknown>;
    }): Promise<void> => {
      await client(`${PATH}/${encodeURIComponent(input.id)}/resolve`, {
        method: "POST",
        body: { status: input.status, result: input.result },
        fallback: "Couldn't record your answer.",
      });
    },
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: proposalKeys.all }),
  });
}
