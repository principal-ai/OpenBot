import { IconKey } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Fragment, useId, useState } from "react";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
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
  ALL_BOTS,
  ALL_BOTS_HELP,
  ALL_BOTS_LABEL,
  type ApiToken,
  apiTokensQueryOptions,
  createApiTokenMutationOptions,
  type NewApiToken,
  revokeApiTokenMutationOptions,
} from "@/lib/api-tokens/api";
import { ClientError } from "@/lib/client";
import { relativeTime } from "@/lib/relative-time";
import { queryClient } from "@/query-client";

/** How long a new token can last, as the server allows: a year at most. */
const LIFETIMES = [
  { days: 7, label: "7 days" },
  { days: 30, label: "30 days" },
  { days: 90, label: "90 days" },
  { days: 365, label: "1 year" },
] as const;

const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

/** The Bots a token reaches, by name, with the id of one that is no longer in the list. */
export function botNames(
  agentIds: readonly string[],
  bots: readonly { id: string; name: string }[],
): string {
  if (agentIds.includes(ALL_BOTS)) return "All your Bots";
  return agentIds
    .map((id) => bots.find((bot) => bot.id === id)?.name ?? id)
    .join(", ");
}

/** One line under a token's name: its Bots, when it ends, and when it was last used. */
export function apiTokenDescription(
  token: ApiToken,
  bots: readonly { id: string; name: string }[],
  lastUsed: (at: string) => string = relativeTime,
): string {
  return [
    `${botNames(token.agentIds, bots)}${token.namedBotsOnly ? " only" : ""}`,
    `expires ${day.format(new Date(token.expiresAt))}`,
    token.lastUsedAt ? `last used ${lastUsed(token.lastUsedAt)}` : "never used",
    ...(token.canPropose ? ["can ask you to create things"] : []),
  ].join(" · ");
}

/** Why the list did not load: a Principal AI with no sign-in of its own has no tokens to make. */
export function apiTokensError(error: Error): string {
  return error instanceof ClientError && error.status === 404
    ? "API tokens aren't available on this Principal AI."
    : error.message;
}

/**
 * Your API tokens: each lets a script or another agent talk to the Bots you chose, as you. Made
 * here, shown once, and revoked here.
 */
export function ApiTokens() {
  const tokens = useQuery(apiTokensQueryOptions());
  const bots = useQuery(agentListQueryOptions());
  const [making, setMaking] = useState(false);
  const [made, setMade] = useState<NewApiToken | null>(null);
  return (
    <PageSection
      title="Your tokens"
      action={
        tokens.isSuccess ? (
          <Button size="sm" onClick={() => setMaking(true)}>
            New token
          </Button>
        ) : null
      }
    >
      {tokens.isPending ? null : tokens.error ? (
        <p className="text-destructive text-sm" role="alert">
          {apiTokensError(tokens.error)}
        </p>
      ) : tokens.data.length === 0 ? (
        <PageEmpty>No tokens yet.</PageEmpty>
      ) : (
        <PageRows>
          {tokens.data.map((token, index) => (
            <Fragment key={token.id}>
              {index > 0 ? <Separator /> : null}
              <ApiTokenRow token={token} bots={bots.data ?? []} />
            </Fragment>
          ))}
        </PageRows>
      )}
      <NewTokenDialog
        open={making}
        onOpenChange={setMaking}
        bots={bots.data ?? []}
        onMade={(token) => {
          setMaking(false);
          setMade(token);
        }}
      />
      <MadeTokenDialog token={made} onClose={() => setMade(null)} />
    </PageSection>
  );
}

function ApiTokenRow({
  token,
  bots,
}: {
  token: ApiToken;
  bots: readonly { id: string; name: string }[];
}) {
  const [asking, setAsking] = useState(false);
  const revoke = useMutation(revokeApiTokenMutationOptions(queryClient));
  return (
    <>
      <Item size="sm">
        <ItemMedia variant="icon">
          <IconKey />
        </ItemMedia>
        <ItemContent>
          <ItemTitle>{token.label}</ItemTitle>
          <ItemDescription>{apiTokenDescription(token, bots)}</ItemDescription>
        </ItemContent>
        <ItemActions>
          <Button
            aria-label={`Revoke ${token.label}`}
            size="sm"
            variant="ghost"
            onClick={() => {
              revoke.reset();
              setAsking(true);
            }}
          >
            Revoke
          </Button>
        </ItemActions>
      </Item>
      <Dialog onOpenChange={setAsking} open={asking}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Revoke {token.label}?</DialogTitle>
          </DialogHeader>
          <DialogBody className="mt-4 text-sm">
            <p>Anything using this token stops working at once.</p>
            {revoke.error ? (
              <p className="mt-2 text-destructive" role="alert">
                {revoke.error.message}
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
              disabled={revoke.isPending}
              onClick={() =>
                revoke.mutate(token.id, { onSuccess: () => setAsking(false) })
              }
            >
              {revoke.isPending ? "Revoking…" : "Revoke"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function NewTokenDialog({
  open,
  onOpenChange,
  bots,
  onMade,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  bots: readonly { id: string; name: string }[];
  onMade(token: NewApiToken): void;
}) {
  const id = useId();
  const [label, setLabel] = useState("");
  const [agentIds, setAgentIds] = useState<string[]>([]);
  const [days, setDays] = useState<number>(90);
  const [canPropose, setCanPropose] = useState(false);
  const [namedBotsOnly, setNamedBotsOnly] = useState(false);
  const create = useMutation(createApiTokenMutationOptions(queryClient));
  const ready = label.trim() !== "" && agentIds.length > 0;
  const all = agentIds.includes(ALL_BOTS);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) create.reset();
        onOpenChange(next);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New token</DialogTitle>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!ready || create.isPending) return;
            create.mutate(
              {
                label: label.trim(),
                agentIds,
                days,
                canPropose,
                namedBotsOnly,
              },
              {
                onSuccess: (token) => {
                  setLabel("");
                  setAgentIds([]);
                  setCanPropose(false);
                  setNamedBotsOnly(false);
                  onMade(token);
                },
              },
            );
          }}
        >
          <DialogBody className="mt-4 flex flex-col gap-4 text-sm">
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${id}-label`}>Name</label>
              <Input
                id={`${id}-label`}
                maxLength={80}
                placeholder="What will use it, like Claude Code"
                required
                value={label}
                onChange={(event) => setLabel(event.target.value)}
              />
            </div>
            <fieldset className="flex flex-col gap-1.5">
              <legend className="mb-1.5">Bots it can talk to</legend>
              {/* biome-ignore lint/a11y/noLabelWithoutControl: the checkbox is the label's control. */}
              <label className="flex items-start gap-2">
                <Checkbox
                  checked={all}
                  onCheckedChange={(checked) => {
                    setAgentIds(checked === true ? [ALL_BOTS] : []);
                    if (checked === true) setNamedBotsOnly(false);
                  }}
                />
                <span>
                  {ALL_BOTS_LABEL}
                  <span className="block text-muted-foreground">
                    {ALL_BOTS_HELP}
                  </span>
                </span>
              </label>
              {all ? null : bots.length === 0 ? (
                <p className="text-muted-foreground">You have no Bots yet.</p>
              ) : (
                <div className="flex max-h-48 flex-col gap-2 overflow-y-auto">
                  {bots.map((bot) => (
                    // biome-ignore lint/a11y/noLabelWithoutControl: the checkbox is the label's control.
                    <label className="flex items-center gap-2" key={bot.id}>
                      <Checkbox
                        checked={agentIds.includes(bot.id)}
                        onCheckedChange={(checked) =>
                          setAgentIds((held) =>
                            checked
                              ? [...held, bot.id]
                              : held.filter((other) => other !== bot.id),
                          )
                        }
                      />
                      {bot.name}
                    </label>
                  ))}
                </div>
              )}
            </fieldset>
            {/* biome-ignore lint/a11y/noLabelWithoutControl: the checkbox is the label's control. */}
            <label className="flex items-start gap-2">
              <Checkbox
                checked={namedBotsOnly}
                disabled={all}
                onCheckedChange={(checked) =>
                  setNamedBotsOnly(checked === true)
                }
              />
              <span>
                Only these Bots
                <span className="block text-muted-foreground">
                  Leave this off and it can also talk to your main Bot, which
                  can ask your other Bots.
                </span>
              </span>
            </label>
            {/* biome-ignore lint/a11y/noLabelWithoutControl: the checkbox is the label's control. */}
            <label className="flex items-start gap-2">
              <Checkbox
                checked={canPropose}
                onCheckedChange={(checked) => setCanPropose(checked === true)}
              />
              <span>
                Can ask you to create Bots and add servers
                <span className="block text-muted-foreground">
                  It can't create anything itself. You approve each one in
                  Settings first.
                </span>
              </span>
            </label>
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${id}-days`}>Expires after</label>
              <select
                className="h-9 rounded-lg border border-input bg-card px-2.5"
                id={`${id}-days`}
                value={days}
                onChange={(event) => setDays(Number(event.target.value))}
              >
                {LIFETIMES.map((lifetime) => (
                  <option key={lifetime.days} value={lifetime.days}>
                    {lifetime.label}
                  </option>
                ))}
              </select>
            </div>
            {create.error ? (
              <p className="text-destructive" role="alert">
                {create.error.message}
              </p>
            ) : null}
          </DialogBody>
          <DialogFooter className="mt-4">
            <Button
              size="sm"
              type="button"
              variant="ghost"
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button
              size="sm"
              type="submit"
              disabled={!ready || create.isPending}
            >
              {create.isPending ? "Making…" : "Make token"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** The new token, shown this once. Closing the dialog is the last anybody sees of it. */
function MadeTokenDialog({
  token,
  onClose,
}: {
  token: NewApiToken | null;
  onClose(): void;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <Dialog
      open={token !== null}
      onOpenChange={(open) => {
        if (!open) {
          setCopied(false);
          onClose();
        }
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Copy your token</DialogTitle>
        </DialogHeader>
        <DialogBody className="mt-4 flex flex-col gap-3 text-sm">
          <p>
            This is the only time it is shown. Anyone who has it can talk to
            these Bots as you, so keep it out of chats and code.
          </p>
          <code className="break-all rounded bg-muted px-2 py-1 text-xs">
            {token?.token}
          </code>
          <p className="text-muted-foreground">
            Principal AI address: {window.location.origin}
          </p>
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button
            size="sm"
            variant="outline"
            onClick={async () => {
              if (!token) return;
              await navigator.clipboard.writeText(token.token);
              setCopied(true);
            }}
          >
            {copied ? "Copied" : "Copy token"}
          </Button>
          <Button size="sm" onClick={onClose}>
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
