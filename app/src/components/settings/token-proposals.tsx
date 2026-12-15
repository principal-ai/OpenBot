import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { ProposedBotCard } from "@/components/agents/proposed-bot";
import { Badge, GalleryFrame } from "@/components/gallery/frame";
import { PageSection } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import type { AgentFormValues } from "@/lib/agents/form";
import { profileUpdateInput, ROLE_DESCRIPTION_MAX } from "@/lib/agents/form";
import { updateAgentMutationOptions } from "@/lib/agents/mutations";
import { createdBotIdIn, wasCreated } from "@/lib/agents/proposal";
import { agentQueryOptions } from "@/lib/agents/queries";
import { useCreateBot } from "@/lib/agents/use-create-bot";
import {
  proposalsQueryOptions,
  resolveProposalMutationOptions,
  type TokenProposal,
} from "@/lib/api-tokens/proposals";
import {
  addServerByUrlMutationOptions,
  grantPlugin,
  invalidatePlugins,
} from "@/lib/plugins/mutations";
import { pluginsPageQueryOptions } from "@/lib/plugins/queries";
import { queryClient } from "@/query-client";

/**
 * What a token has asked you to create or change, waiting for your answer.
 *
 * A token can only ask. Pressing Create or Save here makes your browser call the same endpoint the
 * Bot's own form calls, so it is your action, under your rules, and in the audit trail as yours. A card stays
 * on the page after you answer it, showing what came of it, until you leave.
 */
export function TokenProposals() {
  const waiting = useQuery(proposalsQueryOptions());
  // Kept for the life of the page, so an answered card still shows its result and its link.
  const [seen, setSeen] = useState<TokenProposal[]>([]);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  useEffect(() => {
    const incoming = waiting.data;
    if (!incoming) return;
    setSeen((held) => [
      ...held,
      ...incoming.filter((p) => !held.some((h) => h.id === p.id)),
    ]);
  }, [waiting.data]);
  if (seen.length === 0) return null;
  const answer = (id: string, text: string) =>
    setAnswers((held) => ({ ...held, [id]: text }));
  return (
    <PageSection title="Waiting for you">
      {/* The cards are drawn for a chat column; on this page they fill the width like the rest. */}
      <div className="flex flex-col gap-3 [&_[data-slot=gallery-frame]]:my-0 [&_[data-slot=gallery-frame]]:max-w-none">
        {seen.map((proposal) =>
          proposal.kind === "bot" ? (
            <BotProposal
              answer={answers[proposal.id]}
              key={proposal.id}
              onAnswered={(text) => answer(proposal.id, text)}
              proposal={proposal}
            />
          ) : proposal.kind === "bot_edit" ? (
            <BotEditProposal
              answer={answers[proposal.id]}
              key={proposal.id}
              onAnswered={(text) => answer(proposal.id, text)}
              proposal={proposal}
            />
          ) : (
            <ServerProposal
              answer={answers[proposal.id]}
              key={proposal.id}
              onAnswered={(text) => answer(proposal.id, text)}
              proposal={proposal}
            />
          ),
        )}
      </div>
    </PageSection>
  );
}

function BotProposal({
  proposal,
  answer,
  onAnswered,
}: {
  proposal: Extract<TokenProposal, { kind: "bot" }>;
  answer: string | undefined;
  onAnswered(text: string): void;
}) {
  const createBot = useCreateBot();
  const addServer = useMutation(addServerByUrlMutationOptions(queryClient));
  const resolve = useMutation(resolveProposalMutationOptions(queryClient));
  const tools = proposal.payload.servers ?? [];
  // Creating the Bot is the person's press; the servers they were shown go on with it.
  const create = async (values: AgentFormValues, chosen: string[]) => {
    const made = await createBot(values, chosen);
    const added: string[] = [];
    const failed: string[] = [];
    for (const tool of tools) {
      try {
        const outcome = await addServer.mutateAsync(tool);
        const id = outcome.added ? outcome.server.id : outcome.serverId;
        if (!id) throw new Error(outcome.added ? "" : outcome.error);
        // Only the named actions, and only ones the server really lists: a server's own claim to
        // be read-only is not believed, so the person's approval of this list is the grant.
        if (tool.tools?.length) {
          const page = await queryClient.fetchQuery({
            ...pluginsPageQueryOptions(),
            staleTime: 0,
          });
          const listed = page.servers.find((row) => row.id === id)?.tools ?? [];
          const refs = listed
            .filter((entry) => tool.tools?.includes(entry.name))
            .map((entry) => entry.ref);
          if (refs.length !== tool.tools.length) throw new Error("not listed");
          for (const ref of refs)
            await grantPlugin({ agentId: made.agentId, kind: "mcp", ref });
        }
        added.push(tool.title);
      } catch {
        failed.push(tool.title);
      }
    }
    invalidatePlugins(queryClient);
    return { ...made, tools: added, toolsFailed: failed };
  };
  return (
    <ProposedBotCard
      tools={tools}
      args={{
        name: proposal.payload.name,
        title: proposal.payload.title,
        roleDescription: proposal.payload.roleDescription,
        instructions: proposal.payload.instructions,
        skills: proposal.payload.skills,
      }}
      create={create}
      respond={async (value) => {
        const text = String(value);
        await resolve.mutateAsync({
          id: proposal.id,
          status: wasCreated(text) ? "approved" : "declined",
          result: { message: text, agentId: createdBotIdIn(text) },
        });
        onAnswered(text);
      }}
      result={answer}
    />
  );
}

function ServerProposal({
  proposal,
  answer,
  onAnswered,
}: {
  proposal: Extract<TokenProposal, { kind: "mcp_server" }>;
  answer: string | undefined;
  onAnswered(text: string): void;
}) {
  const add = useMutation(addServerByUrlMutationOptions(queryClient));
  const resolve = useMutation(resolveProposalMutationOptions(queryClient));
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const finish = async (
    status: "approved" | "declined",
    message: string,
    extra: Record<string, unknown> = {},
  ) => {
    await resolve.mutateAsync({
      id: proposal.id,
      status,
      result: { message, ...extra },
    });
    onAnswered(message);
  };
  const press = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const outcome = await add.mutateAsync({
        title: proposal.payload.title,
        url: proposal.payload.url,
      });
      if (!outcome.added) {
        setProblem(outcome.error);
        return;
      }
      await finish(
        "approved",
        outcome.signIn
          ? "Added. It needs you to sign in before Bots can use it."
          : "Added.",
        { serverId: outcome.server.id },
      );
    } catch (cause) {
      setProblem(cause instanceof Error ? cause.message : "Couldn't add it.");
    } finally {
      setBusy(false);
    }
  };
  if (answer !== undefined)
    return (
      <GalleryFrame
        action={<Badge tone="neutral">Done</Badge>}
        title={proposal.payload.title}
      >
        <p className="text-sm">{answer}</p>
        <Link className="mt-2 inline-block text-sm underline" to="/connections">
          Open Connections
        </Link>
      </GalleryFrame>
    );
  return (
    <GalleryFrame
      caption="Something asked to add this server for you."
      title={`Add ${proposal.payload.title}`}
    >
      <p className="break-all font-mono text-sm">{proposal.payload.url}</p>
      <p className="mt-2 text-muted-foreground text-sm">
        Bots can use its tools once it is added. It is sent no key from here. If
        it needs one, add it from Connections.
      </p>
      {problem ? (
        <p className="mt-2 text-destructive text-sm" role="alert">
          {problem}
        </p>
      ) : null}
      <div className="mt-3 flex gap-2">
        <Button disabled={busy} size="sm" onClick={press}>
          {busy ? "Adding…" : "Add server"}
        </Button>
        <Button
          disabled={busy}
          size="sm"
          variant="ghost"
          onClick={() => void finish("declined", "You didn't add this server.")}
        >
          Decline
        </Button>
      </div>
    </GalleryFrame>
  );
}

/**
 * New instructions a token asks you to give a Bot you already have.
 *
 * The Bot's own text is shown beside the asked one, because the ask replaces it whole and a person
 * approving words they cannot compare is approving blind. Saving reads the Bot again first, so what
 * rides along unchanged is what is stored now and not what this page loaded a while ago.
 */
function BotEditProposal({
  proposal,
  answer,
  onAnswered,
}: {
  proposal: Extract<TokenProposal, { kind: "bot_edit" }>;
  answer: string | undefined;
  onAnswered(text: string): void;
}) {
  const { agentId } = proposal.payload;
  const bot = useQuery({ ...agentQueryOptions(agentId), retry: false });
  const update = useMutation(updateAgentMutationOptions(queryClient));
  const resolve = useMutation(resolveProposalMutationOptions(queryClient));
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const name = bot.data?.name ?? "a Bot";
  const finish = async (status: "approved" | "declined", message: string) => {
    await resolve.mutateAsync({
      id: proposal.id,
      status,
      result: { message, agentId },
    });
    onAnswered(message);
  };
  const save = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const current = await queryClient.fetchQuery({
        ...agentQueryOptions(agentId),
        staleTime: 0,
      });
      await update.mutateAsync({
        agentId,
        input: profileUpdateInput(
          current,
          instructionsEdit(proposal.payload, current).patch,
        ),
      });
      await finish(
        "approved",
        `Saved. ${current.name} has the new instructions.`,
      );
    } catch (cause) {
      setProblem(cause instanceof Error ? cause.message : "Couldn't save it.");
    } finally {
      setBusy(false);
    }
  };
  if (answer !== undefined)
    return (
      <GalleryFrame
        action={<Badge tone="neutral">Done</Badge>}
        title={`Instructions for ${name}`}
      >
        <p className="text-sm">{answer}</p>
        <Link
          className="mt-2 inline-block text-sm underline"
          params={{ agentId }}
          to="/bots/$agentId"
        >
          Open the Bot
        </Link>
      </GalleryFrame>
    );
  const edit = bot.data ? instructionsEdit(proposal.payload, bot.data) : null;
  const asked =
    proposal.payload.instructions ?? proposal.payload.roleDescription;
  const same = edit?.now?.trim() === asked.trim();
  return (
    <GalleryFrame
      caption="Something asked to replace this Bot's instructions."
      title={`New instructions for ${name}`}
    >
      {bot.isError ? (
        <p className="text-destructive text-sm" role="alert">
          This Bot could not be loaded, so its instructions cannot be changed
          from here.
        </p>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          <Instructions
            label="Now"
            text={edit ? edit.now || "It has none." : undefined}
          />
          <Instructions label="Asked for" text={asked} />
        </div>
      )}
      {edit?.added ? (
        <p className="mt-2 text-muted-foreground text-sm">
          What it does stays as it is. It is told these after that.
        </p>
      ) : null}
      {same ? (
        <p className="mt-2 text-muted-foreground text-sm">
          These are the instructions it already has.
        </p>
      ) : null}
      {problem ? (
        <p className="mt-2 text-destructive text-sm" role="alert">
          {problem}
        </p>
      ) : null}
      <div className="mt-3 flex gap-2">
        <Button
          disabled={busy || !bot.data || !bot.data.canManage}
          size="sm"
          onClick={save}
        >
          {busy ? "Saving…" : "Save instructions"}
        </Button>
        <Button
          disabled={busy}
          size="sm"
          variant="ghost"
          onClick={() =>
            void finish(
              "declined",
              "You didn't change this Bot's instructions.",
            )
          }
        >
          Decline
        </Button>
      </div>
      {bot.data && !bot.data.canManage ? (
        <p className="mt-2 text-muted-foreground text-sm">
          You can't change this Bot, so there is nothing to save.
        </p>
      ) : null}
    </GalleryFrame>
  );
}

/**
 * Where asked-for instructions go on the Bot as it is now, and the text they replace.
 *
 * A Bot with instructions of its own has them replaced, and what it does is left alone. A Bot that
 * runs on what it does has that replaced, as it always was, when the new text is short enough to
 * be shown to people. Longer text becomes its instructions and what it does stays (`added`), since
 * nothing else could hold it. The older `roleDescription` ask always replaces what it does.
 */
export function instructionsEdit(
  payload: Extract<TokenProposal, { kind: "bot_edit" }>["payload"],
  current: { roleDescription: string; instructions?: string },
): {
  patch: Pick<AgentFormValues, "roleDescription"> | { instructions: string };
  now: string;
  added?: true;
} {
  if (payload.instructions === undefined)
    return {
      patch: { roleDescription: payload.roleDescription },
      now: current.roleDescription,
    };
  const has = current.instructions?.trim() ?? "";
  if (has) return { patch: { instructions: payload.instructions }, now: has };
  if (payload.instructions.trim().length <= ROLE_DESCRIPTION_MAX)
    return {
      patch: { roleDescription: payload.instructions },
      now: current.roleDescription,
    };
  return {
    patch: { instructions: payload.instructions },
    now: "",
    added: true,
  };
}

function Instructions({ label, text }: { label: string; text?: string }) {
  return (
    <div>
      <p className="font-medium text-muted-foreground text-xs">{label}</p>
      {/* Scrolls in place: instructions may run to pages, and the buttons stay in reach. */}
      <p className="mt-1 max-h-80 overflow-y-auto whitespace-pre-wrap rounded-md border border-border p-2 text-sm">
        {text ?? "Loading…"}
      </p>
    </div>
  );
}
