import { IconPlugConnected } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Fragment, useState } from "react";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { agentListQueryOptions } from "@/lib/agents/queries";
import {
  type ConnectedApp,
  connectedAppsQueryOptions,
  disconnectAppMutationOptions,
} from "@/lib/oauth/api";
import { relativeTime } from "@/lib/relative-time";
import { queryClient } from "@/query-client";
import { botNames } from "./api-tokens";

/** One line under a connected app's name: its Bots, what it may ask, and when it last worked. */
export function connectedAppDescription(
  app: ConnectedApp,
  bots: readonly { id: string; name: string }[],
  lastUsed: (at: string) => string = relativeTime,
): string {
  return [
    botNames(app.agentIds, bots),
    ...(app.canPropose ? ["can ask you to create things"] : []),
    app.lastUsedAt ? `last used ${lastUsed(app.lastUsedAt)}` : "never used",
  ].join(" · ");
}

/**
 * Apps that signed in to Principal AI, such as Claude, and what each may reach. Ending one stops it at
 * once: its tokens end and it cannot refresh. Hidden while there are none.
 */
export function ConnectedApps() {
  const apps = useQuery(connectedAppsQueryOptions());
  const bots = useQuery(agentListQueryOptions());
  if (!apps.data || apps.data.length === 0) return null;
  return (
    <PageSection title="Connected apps">
      <PageRows>
        {apps.data.map((app, index) => (
          <Fragment key={app.id}>
            {index > 0 ? <Separator /> : null}
            <ConnectedAppRow app={app} bots={bots.data ?? []} />
          </Fragment>
        ))}
      </PageRows>
    </PageSection>
  );
}

function ConnectedAppRow({
  app,
  bots,
}: {
  app: ConnectedApp;
  bots: readonly { id: string; name: string }[];
}) {
  const [asking, setAsking] = useState(false);
  const disconnect = useMutation(disconnectAppMutationOptions(queryClient));
  return (
    <>
      <Item size="sm">
        <ItemMedia variant="icon">
          <IconPlugConnected />
        </ItemMedia>
        <ItemContent>
          <ItemTitle>{app.clientName}</ItemTitle>
          <ItemDescription>
            {connectedAppDescription(app, bots)}
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          <Button
            aria-label={`Disconnect ${app.clientName}`}
            size="sm"
            variant="ghost"
            onClick={() => {
              disconnect.reset();
              setAsking(true);
            }}
          >
            Disconnect
          </Button>
        </ItemActions>
      </Item>
      <Dialog onOpenChange={setAsking} open={asking}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Disconnect {app.clientName}?</DialogTitle>
          </DialogHeader>
          <DialogBody className="mt-4 text-sm">
            <p>It stops working at once. You can connect it again later.</p>
            {disconnect.error ? (
              <p className="mt-2 text-destructive" role="alert">
                {disconnect.error.message}
              </p>
            ) : null}
          </DialogBody>
          <DialogFooter className="mt-4">
            <Button size="sm" variant="ghost" onClick={() => setAsking(false)}>
              Cancel
            </Button>
            <Button
              size="sm"
              variant="destructive"
              disabled={disconnect.isPending}
              onClick={() =>
                disconnect.mutate(app.id, { onSuccess: () => setAsking(false) })
              }
            >
              {disconnect.isPending ? "Disconnecting…" : "Disconnect"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
