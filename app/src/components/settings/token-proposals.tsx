import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { ProposedBotCard } from "@/components/agents/proposed-bot";
import { Badge, GalleryFrame } from "@/components/gallery/frame";
import { PageSection } from "@/components/layout/page-shell";
import { SharedAppNotice } from "@/components/plugins/shared-app-notice";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { BROWSER_OFF, BROWSER_ON } from "@/lib/agents/browser";
import type { AgentFormValues } from "@/lib/agents/form";
import { profileUpdateInput, ROLE_DESCRIPTION_MAX } from "@/lib/agents/form";
import {
  ISOLATION_NOT_ALLOWED,
  ISOLATION_UNAVAILABLE,
  isolatedExplained,
} from "@/lib/agents/isolation";
import {
  deleteAgentMutationOptions,
  updateAgentMutationOptions,
} from "@/lib/agents/mutations";
import { createdBotIdIn, wasCreated } from "@/lib/agents/proposal";
import {
  agentCapabilitiesQueryOptions,
  agentQueryOptions,
} from "@/lib/agents/queries";
import { useCreateBot } from "@/lib/agents/use-create-bot";
import {
  proposalsQueryOptions,
  resolveProposalMutationOptions,
  type TokenProposal,
} from "@/lib/api-tokens/proposals";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { myCapabilitiesQueryOptions } from "@/lib/enterprise/queries";
import { modelCatalogueQueryOptions } from "@/lib/models/queries";
import {
  addServerByUrlMutationOptions,
  grantPlugin,
  invalidatePlugins,
  refreshPluginServerMutationOptions,
} from "@/lib/plugins/mutations";
import {
  type PluginServer,
  pluginsPageQueryOptions,
} from "@/lib/plugins/queries";
import {
  publishTeamBotMutationOptions,
  teamBotsQueryOptions,
} from "@/lib/team-bots";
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
          ) : proposal.kind === "bot_audience" ? (
            <BotAudienceProposal
              answer={answers[proposal.id]}
              key={proposal.id}
              onAnswered={(text) => answer(proposal.id, text)}
              proposal={proposal}
            />
          ) : proposal.kind === "bot_tools" ? (
            <BotToolsProposal
              answer={answers[proposal.id]}
              key={proposal.id}
              onAnswered={(text) => answer(proposal.id, text)}
              proposal={proposal}
            />
          ) : proposal.kind === "bot_model" ? (
            <BotModelProposal
              answer={answers[proposal.id]}
              key={proposal.id}
              onAnswered={(text) => answer(proposal.id, text)}
              proposal={proposal}
            />
          ) : proposal.kind === "bot_isolated" ? (
            <BotIsolatedProposal
              answer={answers[proposal.id]}
              key={proposal.id}
              onAnswered={(text) => answer(proposal.id, text)}
              proposal={proposal}
            />
          ) : proposal.kind === "bot_browser" ? (
            <BotBrowserProposal
              answer={answers[proposal.id]}
              key={proposal.id}
              onAnswered={(text) => answer(proposal.id, text)}
              proposal={proposal}
            />
          ) : proposal.kind === "bot_delete" ? (
            <BotDeleteProposal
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

/**
 * Whether this person may type a server's key on a card. A key is used by every Bot that uses the
 * server, so only an admin gives one; in the personal edition that is the one person. The same rule
 * as the Add server page, and the server holds to it whatever a card sends.
 */
function useMayGiveKey() {
  const me = useQuery(currentUserQueryOptions()).data;
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  return personal || me?.role === "admin";
}

/** A server's key, typed by the person and sent only by their own press. A proposal never holds one. */
function KeyField({
  id,
  title,
  value,
  disabled,
  onChange,
}: {
  id: string;
  title: string;
  value: string;
  disabled?: boolean;
  onChange(value: string): void;
}) {
  return (
    <div className="mt-3">
      <label className="block font-medium text-sm" htmlFor={id}>
        Key for {title}
      </label>
      <p className="mt-1 text-muted-foreground text-sm">
        Enter the key or token this server gave you. Every Bot that uses the
        server sends it.
      </p>
      <Input
        autoComplete="off"
        className="mt-1"
        disabled={disabled}
        id={id}
        onChange={(event) => onChange(event.target.value)}
        type="password"
        value={value}
      />
    </div>
  );
}

const NEEDS_ADMIN =
  "This server needs a key, and only an admin can add one. Ask an admin to add it.";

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
  const mayGiveKey = useMayGiveKey();
  // Keys the person typed, by server address. Held here only, and gone when the page is left.
  const [keys, setKeys] = useState<Record<string, string>>({});
  const keyed = tools.filter((tool) => tool.needsKey);
  // Creating the Bot is the person's press; the servers they were shown go on with it.
  const create = async (values: AgentFormValues, chosen: string[]) => {
    const made = await createBot(values, chosen);
    const added: string[] = [];
    const failed: string[] = [];
    for (const tool of tools) {
      try {
        const key = mayGiveKey ? keys[tool.url]?.trim() : "";
        const outcome = await addServer.mutateAsync({
          title: tool.title,
          url: tool.url,
          ...(key ? { token: key } : {}),
        });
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
      extra={
        keyed.length === 0 ? null : mayGiveKey ? (
          keyed.map((tool, index) => (
            <KeyField
              id={`proposal-${proposal.id}-key-${index}`}
              key={tool.url}
              onChange={(value) =>
                setKeys((held) => ({ ...held, [tool.url]: value }))
              }
              title={tool.title}
              value={keys[tool.url] ?? ""}
            />
          ))
        ) : (
          <p className="mt-3 text-muted-foreground text-sm">
            {keyed.map((tool) => tool.title).join(", ")}{" "}
            {keyed.length === 1 ? "needs" : "need"} a key, and only an admin can
            add one. The Bot is created without{" "}
            {keyed.length === 1 ? "it" : "them"}.
          </p>
        )
      }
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
  const mayGiveKey = useMayGiveKey();
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Asked for when the proposer said the server needs one, or when the server itself said so.
  const [wantsKey, setWantsKey] = useState(Boolean(proposal.payload.needsKey));
  const [key, setKey] = useState("");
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
        ...(mayGiveKey && key.trim() ? { token: key.trim() } : {}),
      });
      if (!outcome.added) {
        if (outcome.code === "needs-key") {
          setWantsKey(true);
          setProblem(
            mayGiveKey
              ? "This server needs a key. Enter it, then add the server again."
              : NEEDS_ADMIN,
          );
        } else setProblem(outcome.error);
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
        Bots can use its tools once it is added.
      </p>
      {wantsKey && mayGiveKey ? (
        <KeyField
          disabled={busy}
          id={`proposal-${proposal.id}-key`}
          onChange={setKey}
          title={proposal.payload.title}
          value={key}
        />
      ) : wantsKey && !problem ? (
        <p className="mt-2 text-muted-foreground text-sm">{NEEDS_ADMIN}</p>
      ) : null}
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
 * A token asked to change the model a Bot runs on when nobody picked one for the conversation.
 *
 * The model it has now is shown beside the asked one, by the names the model picker uses. Saving
 * is the Bot's own save, sent only the model, so a model that is not offered here is refused by
 * the server exactly as it would be on the Bot's Setup page, and nothing else about the Bot moves.
 */
function BotModelProposal({
  proposal,
  answer,
  onAnswered,
}: {
  proposal: Extract<TokenProposal, { kind: "bot_model" }>;
  answer: string | undefined;
  onAnswered(text: string): void;
}) {
  const { agentId, model } = proposal.payload;
  const bot = useQuery({ ...agentQueryOptions(agentId), retry: false });
  const catalogue = useQuery(modelCatalogueQueryOptions());
  const update = useMutation(updateAgentMutationOptions(queryClient));
  const resolve = useMutation(resolveProposalMutationOptions(queryClient));
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const name = bot.data?.name ?? "a Bot";
  /** A model as the picker names it; the default says which model that is today. */
  const named = (id: string | null | undefined) => {
    const label = (wanted: string) =>
      catalogue.data?.models.find((entry) => entry.id === wanted)?.label ??
      wanted;
    if (id) return label(id);
    return catalogue.data
      ? `Default (${label(catalogue.data.default)})`
      : "Default";
  };
  const offered =
    model === null ||
    !catalogue.data ||
    catalogue.data.models.some((entry) => entry.id === model);
  const same = bot.data ? (bot.data.model ?? null) === model : false;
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
        // Empty takes the Bot's own model away, which is what the default means.
        input: profileUpdateInput(current, { model: model ?? "" }),
      });
      await finish(
        "approved",
        `Saved. ${current.name} runs on ${named(model)}.`,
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
        title={`Model for ${name}`}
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
  const canSave =
    !!bot.data &&
    bot.data.canManage &&
    bot.data.runsOnOpenBotModel === true &&
    offered;
  return (
    <GalleryFrame
      caption="Something asked to change the model this Bot runs on."
      title={`New model for ${name}`}
    >
      {bot.isError ? (
        <p className="text-destructive text-sm" role="alert">
          This Bot could not be loaded, so its model cannot be changed from
          here.
        </p>
      ) : (
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          <dt className="text-muted-foreground">Now</dt>
          <dd>{bot.data ? named(bot.data.model) : "…"}</dd>
          <dt className="text-muted-foreground">Asked for</dt>
          <dd>{named(model)}</dd>
        </dl>
      )}
      <p className="mt-2 text-muted-foreground text-sm">
        A conversation where somebody picked a model keeps their pick.
      </p>
      {same ? (
        <p className="mt-2 text-muted-foreground text-sm">
          This is the model it already runs on.
        </p>
      ) : null}
      {!offered ? (
        <p className="mt-2 text-muted-foreground text-sm">
          That model isn't offered here, so there is nothing to save.
          {catalogue.data?.exposure === "allowed"
            ? " An admin can allow it in Admin, Providers."
            : ""}
        </p>
      ) : null}
      {problem ? (
        <p className="mt-2 text-destructive text-sm" role="alert">
          {problem}
        </p>
      ) : null}
      <div className="mt-3 flex gap-2">
        <Button disabled={busy || !canSave} size="sm" onClick={save}>
          {busy ? "Saving…" : "Save model"}
        </Button>
        <Button
          disabled={busy}
          size="sm"
          variant="ghost"
          onClick={() =>
            void finish("declined", "You didn't change this Bot's model.")
          }
        >
          Decline
        </Button>
      </div>
      {bot.data && !bot.data.canManage ? (
        <p className="mt-2 text-muted-foreground text-sm">
          You can't change this Bot, so there is nothing to save.
        </p>
      ) : bot.data && bot.data.runsOnOpenBotModel !== true ? (
        <p className="mt-2 text-muted-foreground text-sm">
          This Bot runs somewhere else and chooses its own model.
        </p>
      ) : null}
    </GalleryFrame>
  );
}

/**
 * A token asked to turn Isolated on or off for a Bot: a computer of its own, or the computer of
 * whoever is using it.
 *
 * Where it runs now is shown beside what was asked, in the words the Bot's Setup row uses. Saving
 * is the Bot's own save, sent only the switch, so the server asks the owner's "Isolated Bots"
 * switch and the deployment exactly as it would for a click on that row. Turning it on is offered
 * only where that row would offer it; turning it off always is.
 */
function BotIsolatedProposal({
  proposal,
  answer,
  onAnswered,
}: {
  proposal: Extract<TokenProposal, { kind: "bot_isolated" }>;
  answer: string | undefined;
  onAnswered(text: string): void;
}) {
  const { agentId, isolated } = proposal.payload;
  const bot = useQuery({ ...agentQueryOptions(agentId), retry: false });
  const capabilities = useQuery(agentCapabilitiesQueryOptions()).data;
  const mine = useQuery(myCapabilitiesQueryOptions()).data;
  const update = useMutation(updateAgentMutationOptions(queryClient));
  const resolve = useMutation(resolveProposalMutationOptions(queryClient));
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const name = bot.data?.name ?? "a Bot";
  const isPublic = bot.data?.visibility === "public";
  const available = capabilities?.isolationAvailable ?? false;
  const allowed = mine?.capabilities.isolatedComputers !== false;
  /** Where a Bot runs, by whether it has a computer of its own. */
  const where = (own: boolean) =>
    own
      ? "Its own computer"
      : isPublic
        ? "The computer of whoever is using it"
        : "Your computer, alongside your other Bots";
  const same = bot.data ? bot.data.isolated === isolated : false;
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
        input: profileUpdateInput(current, { isolated }),
      });
      await finish(
        "approved",
        isolated
          ? `Saved. ${current.name} runs in its own computer.`
          : current.visibility === "public"
            ? `Saved. ${current.name} runs on the computer of whoever is using it.`
            : `Saved. ${current.name} runs on your computer.`,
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
        title={`Isolated for ${name}`}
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
  // A Bot that comes with Principal AI belongs to nobody, and the switch is a person's.
  const mayChange = !!bot.data && bot.data.canManage && !bot.data.systemOwned;
  const canSave = mayChange && !same && (!isolated || (available && allowed));
  const why = !bot.data
    ? null
    : bot.data.systemOwned
      ? "This Bot comes with Principal AI, so it runs on the computer of whoever is using it."
      : !bot.data.canManage
        ? "You can't change this Bot, so there is nothing to save."
        : same
          ? isolated
            ? "It already has a computer of its own."
            : "It already runs without a computer of its own."
          : !isolated
            ? null
            : !available
              ? ISOLATION_UNAVAILABLE
              : !allowed
                ? ISOLATION_NOT_ALLOWED
                : null;
  return (
    <GalleryFrame
      caption={
        isolated
          ? "Something asked to give this Bot a computer of its own."
          : "Something asked to take away this Bot's own computer."
      }
      title={`Turn ${isolated ? "on" : "off"} Isolated for ${name}?`}
    >
      {bot.isError ? (
        <p className="text-destructive text-sm" role="alert">
          This Bot could not be loaded, so Isolated cannot be changed from here.
        </p>
      ) : (
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          <dt className="text-muted-foreground">Now</dt>
          <dd>{bot.data ? where(bot.data.isolated) : "…"}</dd>
          <dt className="text-muted-foreground">Asked for</dt>
          <dd>{where(isolated)}</dd>
        </dl>
      )}
      <p className="mt-2 text-muted-foreground text-sm">
        {isolated
          ? isolatedExplained(isPublic)
          : "It shares a computer with the other Bots of whoever is using it, with a folder of its own there."}{" "}
        Its files and sign-ins stay on the computer it runs on now.
      </p>
      {why ? <p className="mt-2 text-muted-foreground text-sm">{why}</p> : null}
      {problem ? (
        <p className="mt-2 text-destructive text-sm" role="alert">
          {problem}
        </p>
      ) : null}
      <div className="mt-3 flex gap-2">
        <Button disabled={busy || !canSave} size="sm" onClick={save}>
          {busy ? "Saving…" : `Turn ${isolated ? "on" : "off"} Isolated`}
        </Button>
        <Button
          disabled={busy}
          size="sm"
          variant="ghost"
          onClick={() =>
            void finish("declined", "You didn't change where this Bot runs.")
          }
        >
          Decline
        </Button>
      </div>
    </GalleryFrame>
  );
}

/**
 * A token asked to take the browser away from a Bot, or to give it back.
 *
 * What the Bot has now is shown beside what was asked, in the words its Setup row uses. Saving is
 * the Bot's own save, sent only the switch, so somebody who could not change the Bot there cannot
 * here, and nothing else about the Bot moves.
 */
function BotBrowserProposal({
  proposal,
  answer,
  onAnswered,
}: {
  proposal: Extract<TokenProposal, { kind: "bot_browser" }>;
  answer: string | undefined;
  onAnswered(text: string): void;
}) {
  const { agentId, browser } = proposal.payload;
  const bot = useQuery({ ...agentQueryOptions(agentId), retry: false });
  const update = useMutation(updateAgentMutationOptions(queryClient));
  const resolve = useMutation(resolveProposalMutationOptions(queryClient));
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const name = bot.data?.name ?? "a Bot";
  const same = bot.data ? bot.data.browser === browser : false;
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
        input: profileUpdateInput(current, { browser }),
      });
      await finish(
        "approved",
        browser
          ? `Saved. ${current.name} has its browser.`
          : `Saved. ${current.name} has no browser.`,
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
        title={`Browser for ${name}`}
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
  // A Bot that comes with Principal AI belongs to nobody, so nobody changes it.
  const mayChange = !!bot.data && bot.data.canManage && !bot.data.systemOwned;
  const why = !bot.data
    ? null
    : !mayChange
      ? "You can't change this Bot, so there is nothing to save."
      : same
        ? browser
          ? "It already has its browser."
          : "It already has no browser."
        : null;
  return (
    <GalleryFrame
      caption={
        browser
          ? "Something asked to give this Bot its browser back."
          : "Something asked to take this Bot's browser away."
      }
      title={`Turn ${browser ? "on" : "off"} Browser for ${name}?`}
    >
      {bot.isError ? (
        <p className="text-destructive text-sm" role="alert">
          This Bot could not be loaded, so its browser cannot be changed from
          here.
        </p>
      ) : (
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          <dt className="text-muted-foreground">Now</dt>
          <dd>
            {bot.data ? (bot.data.browser ? BROWSER_ON : BROWSER_OFF) : "…"}
          </dd>
          <dt className="text-muted-foreground">Asked for</dt>
          <dd>{browser ? BROWSER_ON : BROWSER_OFF}</dd>
        </dl>
      )}
      <p className="mt-2 text-muted-foreground text-sm">
        A run that has already started keeps the tools it started with.
      </p>
      {why ? <p className="mt-2 text-muted-foreground text-sm">{why}</p> : null}
      {problem ? (
        <p className="mt-2 text-destructive text-sm" role="alert">
          {problem}
        </p>
      ) : null}
      <div className="mt-3 flex gap-2">
        <Button disabled={busy || !mayChange || same} size="sm" onClick={save}>
          {busy ? "Saving…" : `Turn ${browser ? "on" : "off"} Browser`}
        </Button>
        <Button
          disabled={busy}
          size="sm"
          variant="ghost"
          onClick={() =>
            void finish("declined", "You didn't change this Bot's browser.")
          }
        >
          Decline
        </Button>
      </div>
    </GalleryFrame>
  );
}

/**
 * An ask to delete a Bot, drawn as a card whose one action deletes it.
 *
 * The Bot is named, with what it does, so the person sees what goes before agreeing. Deleting is
 * the Bot page's own delete, so somebody who could not delete it there cannot here, and the words
 * about what is lost are the ones that page uses. A Bot that is already gone has nothing left to
 * delete, and the card says so and can only be put away.
 */
function BotDeleteProposal({
  proposal,
  answer,
  onAnswered,
}: {
  proposal: Extract<TokenProposal, { kind: "bot_delete" }>;
  answer: string | undefined;
  onAnswered(text: string): void;
}) {
  const { agentId } = proposal.payload;
  const bot = useQuery({ ...agentQueryOptions(agentId), retry: false });
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const remove = useMutation(deleteAgentMutationOptions(queryClient));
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
  const deleteIt = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await remove.mutateAsync(agentId);
      await finish("approved", `Deleted ${name}.`);
    } catch (cause) {
      setProblem(
        cause instanceof Error ? cause.message : "Couldn't delete it.",
      );
    } finally {
      setBusy(false);
    }
  };
  if (answer !== undefined)
    return (
      <GalleryFrame
        action={<Badge tone="neutral">Done</Badge>}
        title={`Delete ${name}`}
      >
        <p className="text-sm">{answer}</p>
      </GalleryFrame>
    );
  return (
    <GalleryFrame
      caption="Something asked to delete this Bot."
      title={`Delete ${name}?`}
    >
      {bot.isError ? (
        <p className="text-muted-foreground text-sm">
          This Bot could not be loaded. It may already be deleted, so there is
          nothing to delete from here.
        </p>
      ) : (
        <>
          {bot.data?.roleDescription ? (
            <p className="text-sm">{bot.data.roleDescription}</p>
          ) : null}
          <p className="mt-2 text-muted-foreground text-sm">
            {personal
              ? "You can still read your conversations with it, but it can't reply. You can't undo this."
              : "It's deleted for everyone. You can't undo this."}
          </p>
        </>
      )}
      {problem ? (
        <p className="mt-2 text-destructive text-sm" role="alert">
          {problem}
        </p>
      ) : null}
      <div className="mt-3 flex gap-2">
        <Button
          disabled={busy || !bot.data?.canManage}
          size="sm"
          variant="destructive"
          onClick={deleteIt}
        >
          {busy ? "Deleting…" : "Delete Bot"}
        </Button>
        <Button
          disabled={busy}
          size="sm"
          variant="ghost"
          onClick={() => void finish("declined", "You kept this Bot.")}
        >
          {bot.isError ? "Dismiss" : "Decline"}
        </Button>
      </div>
      {bot.data && !bot.data.canManage ? (
        <p className="mt-2 text-muted-foreground text-sm">
          You can't delete this Bot, so there is nothing to do here.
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

/**
 * Two addresses of one server: compared without case, a trailing slash, or what follows a `?` or a
 * `#`. A token is shown a server's address without its query (read_bot), so that is what it asks by.
 */
const sameAddress = (a: string, b: string) => {
  const plain = (value: string) => {
    try {
      const url = new URL(value);
      url.hash = "";
      url.search = "";
      return url.toString().replace(/\/+$/, "").toLowerCase();
    } catch {
      return value.trim().toLowerCase();
    }
  };
  return plain(a) === plain(b);
};

/**
 * What an ask for tools comes to against the server as it lists them now: the ones to turn on, the
 * ones the Bot already has, and the names the server does not list. Only a tool the server really
 * lists can be granted, so a made-up name is shown as missing and never switched on.
 */
export function toolsAsked(
  server: Pick<PluginServer, "tools"> | undefined,
  agentId: string,
  asked: string[],
) {
  const names = [...new Set(asked)];
  const listed = (name: string) =>
    server?.tools.find((tool) => tool.name === name);
  return {
    add: names.flatMap((name) => {
      const tool = listed(name);
      return tool && !tool.grantedTo.includes(agentId) ? [tool] : [];
    }),
    has: names.filter((name) => listed(name)?.grantedTo.includes(agentId)),
    missing: names.filter((name) => !listed(name)),
  };
}

/**
 * More tools a token asks you to let a Bot use, on a server you already added.
 *
 * Each tool is named with what the server says it does and whether it changes anything, because the
 * approval is the grant. The server's list is read again before anything is shown as missing and
 * again before anything is turned on, so a tool the server gained a minute ago is found and one it
 * dropped is not granted. Tools are only turned on here; taking one away is done on the Bot's page.
 */
function BotToolsProposal({
  proposal,
  answer,
  onAnswered,
}: {
  proposal: Extract<TokenProposal, { kind: "bot_tools" }>;
  answer: string | undefined;
  onAnswered(text: string): void;
}) {
  const { agentId, url, tools } = proposal.payload;
  const bot = useQuery({ ...agentQueryOptions(agentId), retry: false });
  const page = useQuery(pluginsPageQueryOptions());
  const refresh = useMutation(refreshPluginServerMutationOptions(queryClient));
  const resolve = useMutation(resolveProposalMutationOptions(queryClient));
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const name = bot.data?.name ?? "a Bot";
  const server = page.data?.servers.find((row) => sameAddress(row.url, url));
  const asked = toolsAsked(server, agentId, tools);
  const finish = async (status: "approved" | "declined", message: string) => {
    await resolve.mutateAsync({
      id: proposal.id,
      status,
      result: { message, agentId },
    });
    onAnswered(message);
  };
  const allow = async () => {
    if (!server) return;
    setBusy(true);
    setProblem(null);
    try {
      // The server is asked for its tools again first: the one asked for may be newer than our copy.
      await refresh.mutateAsync(server.id).catch(() => undefined);
      const fresh = await queryClient.fetchQuery({
        ...pluginsPageQueryOptions(),
        staleTime: 0,
      });
      const now = toolsAsked(
        fresh.servers.find((row) => row.id === server.id),
        agentId,
        tools,
      );
      if (now.missing.length > 0) {
        setProblem(
          `${server.title} does not list ${now.missing.join(", ")}, so nothing was changed.`,
        );
        return;
      }
      for (const tool of now.add)
        await grantPlugin({ agentId, kind: "mcp", ref: tool.ref });
      invalidatePlugins(queryClient);
      const names = tools.join(", ");
      await finish(
        "approved",
        now.add.length > 0
          ? `Allowed. ${name} can use ${names} on ${server.title}.`
          : `${name} could already use ${names} on ${server.title}.`,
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
        title={`Tools for ${name}`}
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
  const canManage = bot.data?.canManage ?? false;
  return (
    <GalleryFrame
      caption="Something asked to let this Bot use more tools."
      title={`More tools for ${name}`}
    >
      <p className="break-all font-mono text-sm">{url}</p>
      {bot.isError ? (
        <p className="mt-2 text-destructive text-sm" role="alert">
          This Bot could not be loaded, so its tools cannot be changed from
          here.
        </p>
      ) : page.data && !server ? (
        <p className="mt-2 text-muted-foreground text-sm">
          You have not added this server, so there is nothing to allow. Add it
          from Connections first.
        </p>
      ) : (
        <ul className="mt-2 flex flex-col gap-2">
          {[...new Set(tools)].map((tool) => {
            const listed = server?.tools.find((row) => row.name === tool);
            return (
              <li className="text-sm" key={tool}>
                <span className="font-mono">{tool}</span>
                {!page.data ? null : !listed ? (
                  <span className="text-muted-foreground">
                    {" "}
                    · not listed yet. Allowing checks the server again.
                  </span>
                ) : asked.has.includes(tool) ? (
                  <span className="text-muted-foreground">
                    {" "}
                    · it can use this already
                  </span>
                ) : (
                  <span className="text-muted-foreground">
                    {" "}
                    ·{" "}
                    {listed.destructive
                      ? "can delete things"
                      : listed.effect === "read"
                        ? "reads only"
                        : "can change things"}
                    {listed.description ? `. ${listed.description}` : ""}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {problem ? (
        <p className="mt-2 text-destructive text-sm" role="alert">
          {problem}
        </p>
      ) : null}
      <div className="mt-3 flex gap-2">
        <Button
          disabled={busy || !server || !canManage}
          size="sm"
          onClick={allow}
        >
          {busy ? "Allowing…" : "Allow these tools"}
        </Button>
        <Button
          disabled={busy}
          size="sm"
          variant="ghost"
          onClick={() =>
            void finish("declined", "You didn't change this Bot's tools.")
          }
        >
          Decline
        </Button>
      </div>
      {bot.data && !canManage ? (
        <p className="mt-2 text-muted-foreground text-sm">
          You can't change this Bot, so there is nothing to allow.
        </p>
      ) : null}
    </GalleryFrame>
  );
}

/** Who an ask would publish a Bot to, as one line a person reads. */
export function audienceAsked(
  payload: Extract<TokenProposal, { kind: "bot_audience" }>["payload"],
): string {
  if (payload.audience === "team") return "The whole team";
  return [
    ...payload.emails,
    ...payload.groups.map((group) => `group ${group}`),
  ].join(", ");
}

/**
 * Who a token asks you to publish a Bot to.
 *
 * Every name is shown, with who it is published to now, because the ask replaces that whole.
 * Publishing is the Bot page's own call: only a Bot you may publish can be, and a shared account
 * the Bot uses follows the same rule it follows there, which the notice says before the press.
 */
function BotAudienceProposal({
  proposal,
  answer,
  onAnswered,
}: {
  proposal: Extract<TokenProposal, { kind: "bot_audience" }>;
  answer: string | undefined;
  onAnswered(text: string): void;
}) {
  const { agentId } = proposal.payload;
  const bot = useQuery({ ...agentQueryOptions(agentId), retry: false });
  const team = useQuery(teamBotsQueryOptions());
  const publish = useMutation(publishTeamBotMutationOptions(queryClient));
  const resolve = useMutation(resolveProposalMutationOptions(queryClient));
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const name = bot.data?.name ?? "a Bot";
  const asked = audienceAsked(proposal.payload);
  const current = team.data?.teamBots.find((row) => row.id === agentId);
  const publishable =
    team.data?.publishable.some((row) => row.id === agentId) ?? false;
  const now = !team.data
    ? undefined
    : !current
      ? "Not published"
      : current.audience === "team"
        ? "The whole team"
        : [
            ...(current.people ?? []),
            ...(current.groups ?? []).map((group) => `group ${group}`),
          ].join(", ");
  const finish = async (status: "approved" | "declined", message: string) => {
    await resolve.mutateAsync({
      id: proposal.id,
      status,
      result: { message, agentId },
    });
    onAnswered(message);
  };
  const press = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await publish.mutateAsync(
        proposal.payload.audience === "team"
          ? { botId: agentId, audience: "team", emails: [], groups: [] }
          : {
              botId: agentId,
              audience: "people",
              emails: proposal.payload.emails,
              groups: proposal.payload.groups,
            },
      );
      await finish(
        "approved",
        proposal.payload.audience === "team"
          ? `Published. Everyone on the team can use ${name}.`
          : `Published. ${name} is published to ${asked}.`,
      );
    } catch (cause) {
      setProblem(
        cause instanceof Error ? cause.message : "Couldn't publish it.",
      );
    } finally {
      setBusy(false);
    }
  };
  if (answer !== undefined)
    return (
      <GalleryFrame
        action={<Badge tone="neutral">Done</Badge>}
        title={`Publish ${name}`}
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
  return (
    <GalleryFrame
      caption="Something asked to publish this Bot."
      title={`Publish ${name}`}
    >
      {bot.isError ? (
        <p className="text-destructive text-sm" role="alert">
          This Bot could not be loaded, so it cannot be published from here.
        </p>
      ) : (
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          <dt className="text-muted-foreground">Now</dt>
          <dd className="min-w-0 break-words">{now ?? "Loading…"}</dd>
          <dt className="text-muted-foreground">Asked for</dt>
          <dd className="min-w-0 break-words">{asked}</dd>
        </dl>
      )}
      <p className="mt-2 text-muted-foreground text-sm">
        Each person's conversations with it are private. You can unpublish it on
        its page at any time.
      </p>
      <div className="mt-2">
        <SharedAppNotice botId={agentId} reason="publish" />
      </div>
      {problem ? (
        <p className="mt-2 text-destructive text-sm" role="alert">
          {problem}
        </p>
      ) : null}
      <div className="mt-3 flex gap-2">
        <Button disabled={busy || !publishable} size="sm" onClick={press}>
          {busy ? "Publishing…" : "Publish"}
        </Button>
        <Button
          disabled={busy}
          size="sm"
          variant="ghost"
          onClick={() =>
            void finish("declined", "You didn't publish this Bot.")
          }
        >
          Decline
        </Button>
      </div>
      {team.data && !publishable ? (
        <p className="mt-2 text-muted-foreground text-sm">
          You can't publish this Bot, so there is nothing to change.
        </p>
      ) : null}
    </GalleryFrame>
  );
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
