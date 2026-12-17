import { useMutation, useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { ALL_BOTS, ALL_BOTS_HELP, ALL_BOTS_LABEL } from "@/lib/api-tokens/api";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import {
  answerConnectMutationOptions,
  type ConnectRequest,
  connectRequestQueryOptions,
} from "@/lib/oauth/api";

/** What to tell the person about who is asking, from what the server knows of where it goes next. */
export function describeApp(app: ConnectRequest["client"]): {
  title: string;
  warning: string | null;
} {
  // Claude's own apps are known, but anybody can start a sign-in from Claude with a link, so the
  // person is still asked whether they began it.
  if (app.verified)
    return {
      title: `Connect ${app.name} to Principal AI`,
      warning:
        "Only continue if you just chose to connect Principal AI in Claude.",
    };
  if (app.local)
    return {
      title: `Connect ${app.name} to Principal AI`,
      warning:
        "This is an app running on your computer. Only continue if you just started it.",
    };
  // An installed app is sent back through its own scheme, which is all that is known about it.
  if (app.installed)
    return {
      title: `Connect ${app.name} to Principal AI`,
      warning: `This is an app installed on this device (${app.host}). Only continue if you just started signing in from it.`,
    };
  return {
    title: `Connect ${app.name} to Principal AI`,
    warning: `This isn't one of Claude's apps. It will send you to ${app.host}. Only continue if you started this yourself.`,
  };
}

/**
 * Where an app that signs in with Principal AI asks the person what it may do.
 *
 * Nothing is chosen for them: no Bot is ticked, and "ask me to create things" is off. The app gets
 * the Bots they pick and nothing else, or every Bot they can talk to when they tick that, and they can take it back any time under Settings, API tokens.
 */
export function ConnectScreen({ id }: { id: string }) {
  const request = useQuery(connectRequestQueryOptions(id));
  const bots = useQuery(agentListQueryOptions());
  const me = useQuery(currentUserQueryOptions());
  const answer = useMutation(answerConnectMutationOptions());
  const [agentIds, setAgentIds] = useState<string[]>([]);
  const [canPropose, setCanPropose] = useState(false);
  const group = useId();
  const all = agentIds.includes(ALL_BOTS);

  const go = (input: Parameters<typeof answer.mutate>[0]) =>
    answer.mutate(input, {
      // A document navigation, because the app's address is somewhere else.
      onSuccess: ({ redirectUrl }) => window.location.assign(redirectUrl),
    });

  if (request.isPending)
    return (
      <Frame>
        <p className="text-muted-foreground text-sm">Loading…</p>
      </Frame>
    );
  if (request.error)
    return (
      <Frame>
        <p className="text-sm" role="alert">
          {request.error.message}
        </p>
      </Frame>
    );
  const { title, warning } = describeApp(request.data.client);
  const done = answer.isSuccess;
  return (
    <Frame>
      <h1 className="font-semibold text-lg">{title}</h1>
      <p className="mt-1 text-muted-foreground text-sm">
        It will be able to talk to the Bots you choose, as you
        {me.data?.email ? ` (${me.data.email})` : ""}.
      </p>
      {warning ? (
        <p
          className="mt-3 rounded-lg border border-border bg-muted px-3 py-2 text-sm"
          role="note"
        >
          {warning}
        </p>
      ) : null}
      <fieldset
        className="mt-4 flex flex-col gap-2"
        aria-labelledby={`${group}-bots`}
      >
        <legend className="mb-1 font-medium text-sm" id={`${group}-bots`}>
          Bots it can reach
        </legend>
        {/* biome-ignore lint/a11y/noLabelWithoutControl: the checkbox is the label's control. */}
        <label className="flex items-start gap-2 text-sm">
          <Checkbox
            checked={all}
            onCheckedChange={(checked) =>
              setAgentIds(checked === true ? [ALL_BOTS] : [])
            }
          />
          <span>
            {ALL_BOTS_LABEL}
            <span className="block text-muted-foreground">{ALL_BOTS_HELP}</span>
          </span>
        </label>
        {all ? null : bots.data?.length === 0 ? (
          <p className="text-muted-foreground text-sm">You have no Bots yet.</p>
        ) : (
          <div className="flex max-h-56 flex-col gap-2 overflow-y-auto text-sm">
            {(bots.data ?? []).map((bot) => (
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
      <label className="mt-4 flex items-start gap-2 text-sm">
        <Checkbox
          checked={canPropose}
          onCheckedChange={(checked) => setCanPropose(checked === true)}
        />
        <span>
          Let it ask you to create Bots and add servers
          <span className="block text-muted-foreground">
            It can't create anything itself. You approve each one in Settings
            first.
          </span>
        </span>
      </label>
      {answer.error ? (
        <p className="mt-3 text-destructive text-sm" role="alert">
          {answer.error.message}
        </p>
      ) : null}
      <div className="mt-5 flex justify-end gap-2">
        <Button
          disabled={answer.isPending || done}
          size="sm"
          variant="ghost"
          onClick={() => go({ id, answer: "deny" })}
        >
          Cancel
        </Button>
        <Button
          disabled={agentIds.length === 0 || answer.isPending || done}
          size="sm"
          onClick={() => go({ id, answer: "approve", agentIds, canPropose })}
        >
          {answer.isPending || done ? "Connecting…" : "Connect"}
        </Button>
      </div>
    </Frame>
  );
}

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <main className="flex min-h-svh items-center justify-center bg-background p-4">
      <div className="w-full max-w-md rounded-xl border border-border bg-card p-6">
        {children}
      </div>
    </main>
  );
}
