import {
  mutationOptions,
  type QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import { client } from "@/lib/client";

/** A token as the server lists it. The token itself is sent once, when it is made. */
export type ApiToken = {
  id: string;
  label: string;
  agentIds: string[];
  /** Whether it may ask you to create a Bot or add a server. It creates neither itself. */
  canPropose: boolean;
  /** Whether it talks to the Bots it names and never to your main Bot. */
  namedBotsOnly: boolean;
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
};
export type NewApiToken = ApiToken & { token: string };

const PATH = "/api/delivery/tokens";
export const apiTokenKeys = { all: ["api-tokens"] as const };

export const apiTokensQueryOptions = () =>
  queryOptions({
    queryKey: apiTokenKeys.all,
    queryFn: async (): Promise<ApiToken[]> =>
      (
        (await (
          await client(PATH, { fallback: "Couldn't load your API tokens." })
        ).json()) as { tokens: ApiToken[] }
      ).tokens,
  });

export function createApiTokenMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (input: {
      label: string;
      agentIds: string[];
      days: number;
      canPropose?: boolean;
      namedBotsOnly?: boolean;
    }): Promise<NewApiToken> =>
      (
        await client(PATH, {
          method: "POST",
          body: input,
          fallback: "Couldn't make the token.",
        })
      ).json(),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: apiTokenKeys.all }),
  });
}

export function revokeApiTokenMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (id: string): Promise<void> => {
      await client(`${PATH}/${encodeURIComponent(id)}`, {
        method: "DELETE",
        fallback: "Couldn't revoke the token.",
      });
    },
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: apiTokenKeys.all }),
  });
}

/**
 * What a token or a connected app names in place of Bots when it is for every Bot you can talk to,
 * the ones added later included. It stands alone in `agentIds`; the server reads it the same way.
 */
export const ALL_BOTS = "*";
export const ALL_BOTS_LABEL = "All your Bots";
export const ALL_BOTS_HELP =
  "It also reaches Bots you create or are given later.";
