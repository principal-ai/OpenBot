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
        /** What it would be told beyond what it does. */
        instructions?: string;
        skills?: string[];
        /** `needsKey`: the proposer says the server answers only to a key, typed on the card. */
        servers?: {
          title: string;
          url: string;
          tools?: string[];
          needsKey?: boolean;
        }[];
      };
      createdAt: string;
    }
  | {
      id: string;
      kind: "mcp_server";
      payload: { title: string; url: string; needsKey?: boolean };
      createdAt: string;
    }
  | {
      id: string;
      /** Who a Bot that exists is published to. It replaces whoever it is published to now. */
      kind: "bot_audience";
      payload:
        | { agentId: string; audience: "team" }
        | {
            agentId: string;
            audience: "people";
            emails: string[];
            groups: string[];
          };
      createdAt: string;
    }
  | {
      id: string;
      /** New instructions for a Bot that exists. */
      kind: "bot_edit";
      /**
       * `instructions` is the text the Bot is to be told, which the card places
       * (`instructionsEdit`). `roleDescription` is the older spelling, which replaces what it does.
       */
      payload:
        | { agentId: string; roleDescription: string; instructions?: never }
        | { agentId: string; instructions: string; roleDescription?: never };
      createdAt: string;
    }
  | {
      id: string;
      /** More of a server's tools for a Bot that exists. `url` names a server already added. */
      kind: "bot_tools";
      payload: { agentId: string; url: string; tools: string[] };
      createdAt: string;
    }
  | {
      id: string;
      /** The model a Bot that exists runs on by default. Null asks for the deployment's own. */
      kind: "bot_model";
      payload: { agentId: string; model: string | null };
      createdAt: string;
    }
  | {
      id: string;
      /** Whether a Bot that exists has a computer of its own (Isolated on its Setup page). */
      kind: "bot_isolated";
      payload: { agentId: string; isolated: boolean };
      createdAt: string;
    }
  | {
      id: string;
      /** Whether a Bot that exists is given the browser on its computer. */
      kind: "bot_browser";
      payload: { agentId: string; browser: boolean };
      createdAt: string;
    }
  | {
      id: string;
      /** Deleting a Bot that exists. */
      kind: "bot_delete";
      payload: { agentId: string };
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
