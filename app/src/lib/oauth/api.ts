import {
  mutationOptions,
  type QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import { client } from "@/lib/client";

/** What the consent screen says about the app that is signing in. */
export type ConnectRequest = {
  client: {
    name: string;
    /** Where the app will send the browser next. */
    host: string;
    /** One of Claude's own apps. */
    verified: boolean;
    /** An app running on this computer. */
    local: boolean;
    /** An installed app, sent back through a scheme of its own. `host` is then that scheme. */
    installed?: boolean;
  };
  expiresAt: string;
};

export type ConnectedApp = {
  id: string;
  clientName: string;
  agentIds: string[];
  canPropose: boolean;
  createdAt: string;
  lastUsedAt: string | null;
};

const PATH = "/api/oauth";
export const oauthKeys = {
  request: (id: string) => ["oauth-request", id] as const,
  grants: ["oauth-grants"] as const,
};

export const connectRequestQueryOptions = (id: string) =>
  queryOptions({
    queryKey: oauthKeys.request(id),
    retry: false,
    queryFn: async (): Promise<ConnectRequest> =>
      (
        await client(`${PATH}/requests/${encodeURIComponent(id)}`, {
          fallback:
            "This request has expired. Go back to the app and connect again.",
        })
      ).json(),
  });

/** Answers the request and returns the address to send the browser to: the app, with its code or its refusal. */
export function answerConnectMutationOptions() {
  return mutationOptions({
    mutationFn: async (input: {
      id: string;
      answer: "approve" | "deny";
      agentIds?: string[];
      canPropose?: boolean;
    }): Promise<{ redirectUrl: string }> =>
      (
        await client(
          `${PATH}/requests/${encodeURIComponent(input.id)}/${input.answer}`,
          {
            method: "POST",
            body:
              input.answer === "approve"
                ? { agentIds: input.agentIds, canPropose: input.canPropose }
                : {},
            fallback: "Couldn't record your answer. Try again.",
          },
        )
      ).json(),
  });
}

export const connectedAppsQueryOptions = () =>
  queryOptions({
    queryKey: oauthKeys.grants,
    queryFn: async (): Promise<ConnectedApp[]> =>
      (
        (await (
          await client(`${PATH}/grants`, {
            fallback: "Couldn't load your connected apps.",
          })
        ).json()) as { grants: ConnectedApp[] }
      ).grants,
  });

export function disconnectAppMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (id: string): Promise<void> => {
      await client(`${PATH}/grants/${encodeURIComponent(id)}`, {
        method: "DELETE",
        fallback: "Couldn't disconnect that app.",
      });
    },
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: oauthKeys.grants }),
  });
}
