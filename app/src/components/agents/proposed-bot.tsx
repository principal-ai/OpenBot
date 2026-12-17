import { Link } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Badge, GalleryFrame } from "@/components/gallery/frame";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  type AgentFormValues,
  INSTRUCTIONS_MAX,
  ROLE_DESCRIPTION_MAX,
} from "@/lib/agents/form";
import {
  botCardAnswer,
  checkProposal,
  createdBotIdIn,
  type ProposedBot,
  wasCreated,
} from "@/lib/agents/proposal";

/**
 * The coworker a Bot has written, put in front of the person before it exists.
 *
 * WHY THERE IS A CARD AT ALL. A coworker is not a document: the role description below becomes a
 * standing instruction handed to a model on every turn in every channel it is in, and it was written
 * by something that was told about the job second-hand. So the same rule the template consent screen
 * follows applies here — the whole of that text is shown, unabridged and unclipped, before anything
 * is created, because a person cannot agree to instructions they were not shown.
 *
 * The whole tool is this card. There is no handler behind it: the run suspends here, and nothing is
 * written until a button is pressed.
 *
 * WHAT IT DELIBERATELY CANNOT DO. No address, no connector, no tool, no boundary and no visibility
 * change. The one exception is `tools`, which only a token's proposal passes: the servers are drawn
 * on the card, in the person's sight, and are added and given to the Bot only by the press that
 * creates it. A Bot writing in a conversation never passes it. The coworker arrives private, holding whatever skills were agreed and nothing else, and
 * everything it might reach is granted afterwards on its profile by somebody who may. A card that
 * could grant capability would make "ask the Bot for it" the fastest route around the screens that
 * exist to decide it.
 */

/** What creating actually did, since creating and granting are two calls and one can fail alone. */
export type CreatedBot = {
  agentId: string;
  name: string;
  granted: string[];
  failed: string[];
  /** Servers added and given to the Bot, and those that could not be. */
  tools?: string[];
  toolsFailed?: string[];
};

export type ProposedBotCardProps = {
  /** Partial while the model is still streaming the arguments. */
  args: Partial<ProposedBot>;
  /**
   * A coworker already here whose name this one reuses, when there is one.
   *
   * Drives the wording and nothing else. Names do not have to be unique, so this is not a refusal —
   * it is the fact somebody needs in order to notice they are about to end up with two Renewal Desks
   * on one roster and no way to tell them apart in a channel list.
   */
  clashes?: { title: string; ownership: string };
  /** Answering resumes the Bot. Absent while streaming, and once this card has been answered. */
  respond?: (result: unknown) => Promise<void>;
  /** The recorded answer, once there is one. Completed cards show it instead of controls. */
  result?: string;
  /** Servers the Bot would use, shown before anything is added. Only a token's proposal has them. */
  tools?: { title: string; url: string; tools?: string[] }[];
  /** Drawn under the details while the card waits for an answer: a key a server needs, say. */
  extra?: ReactNode;
  create: (values: AgentFormValues, skills: string[]) => Promise<CreatedBot>;
};

export function ProposedBotCard({
  args,
  clashes,
  respond,
  result,
  tools,
  extra,
  create,
}: ProposedBotCardProps) {
  const [sending, setSending] = useState<"create" | "decline" | null>(null);
  /**
   * A refusal from the server, kept on the card rather than answered with.
   *
   * The run stays suspended, because both things worth doing next need it to be — pressing again
   * after whatever the refusal named has been dealt with, or declining. Answering the tool with the
   * error would end the turn and leave the person retyping their request.
   */
  const [refusal, setRefusal] = useState<string | null>(null);
  /**
   * The person's own wording of the instructions, or null while they have not touched them.
   *
   * Null rather than a copy of the proposal, because the arguments stream in and a copy taken on the
   * first render would keep the half that had arrived. Whatever is here is what gets created.
   */
  const [edited, setEdited] = useState<string | null>(null);

  if (result !== undefined) {
    /*
     * The coworker read back out of the answer rather than out of state. This card is re-rendered
     * from the transcript on every reload, when whatever this component remembered is gone; the id
     * is the server's, so unlike a skill's slug it is not in the arguments either. See
     * `createdBotIdIn`.
     */
    const madeId = wasCreated(result) ? createdBotIdIn(result) : null;
    return (
      <GalleryFrame
        action={<Badge tone="neutral">Done</Badge>}
        title={titleFor(args.name, clashes)}
      >
        <p className="text-sm">{result}</p>
        {madeId ? <TalkToIt agentId={madeId} name={args.name} /> : null}
      </GalleryFrame>
    );
  }

  if (!respond) {
    return (
      <GalleryFrame title={titleFor(args.name, clashes)}>
        <p className="text-muted-foreground text-sm">Writing the Bot…</p>
      </GalleryFrame>
    );
  }

  const checked = checkProposal(args);
  if (!checked.ok) {
    return <Unwritable problems={checked.problems} respond={respond} />;
  }
  const { values: proposed, skills } = checked;
  /*
   * Most proposals are one text: what the Bot does is what it is told, and the box below edits it.
   * One that brings longer instructions of its own keeps what it does as a row above, shown whole,
   * and the box edits the instructions, to their own limit.
   */
  const separate = proposed.instructions !== undefined;
  const limit = separate ? INSTRUCTIONS_MAX : ROLE_DESCRIPTION_MAX;
  const instructions =
    edited ?? proposed.instructions ?? proposed.roleDescription;
  const length = instructions.trim().length;
  const over = length - limit;
  const empty = length === 0;
  const values = separate
    ? { ...proposed, instructions: instructions.trim() }
    : { ...proposed, roleDescription: instructions.trim() };
  const count = `${length.toLocaleString("en-US")} of ${limit.toLocaleString("en-US")}`;

  const make = async () => {
    setSending("create");
    setRefusal(null);
    let outcome: CreatedBot;
    try {
      outcome = await create(values, skills);
    } catch (cause) {
      // Left on the card with the buttons still live. See `refusal` above.
      setSending(null);
      setRefusal(
        cause instanceof Error ? cause.message : "The Bot wasn't created.",
      );
      return;
    }
    /*
     * Pressing again is not offered from here on: the coworker exists, and a second press would make
     * a second one. The answer carries its id, which is what the completed card links to.
     */
    await answer(respond, botCardAnswer.created(outcome));
  };

  const decline = async () => {
    setSending("decline");
    await answer(respond, botCardAnswer.declined());
  };

  return (
    <GalleryFrame
      action={<Badge tone="caution">Waiting on you</Badge>}
      caption={
        clashes
          ? `There's already a ${clashes.title}, and it's ${clashes.ownership === "the deployment's" ? "built into Principal AI" : clashes.ownership}. Two Bots with the same name are hard to tell apart.`
          : "Nothing is created until you press Create it."
      }
      title={titleFor(values.name, clashes)}
    >
      <dl className="grid grid-cols-[minmax(0,7rem)_1fr] gap-x-4 gap-y-1.5 text-sm">
        <dt className="truncate text-muted-foreground">Name</dt>
        <dd className="min-w-0 break-words font-medium">{values.name}</dd>
        <dt className="truncate text-muted-foreground">Job</dt>
        <dd className="min-w-0 break-words">{values.title}</dd>
        {separate ? (
          <>
            <dt className="truncate text-muted-foreground">What it does</dt>
            <dd className="min-w-0 whitespace-pre-wrap break-words">
              {values.roleDescription}
            </dd>
          </>
        ) : null}
        {tools?.length ? (
          <>
            <dt className="truncate text-muted-foreground">Tools</dt>
            <dd className="min-w-0 break-words">
              {tools.map((tool) => (
                <span className="block" key={tool.url}>
                  {tool.title}{" "}
                  <span className="font-mono text-muted-foreground text-xs">
                    {tool.url}
                  </span>
                  <span className="block text-muted-foreground text-xs">
                    {tool.tools?.length
                      ? `Actions: ${tool.tools.join(", ")}`
                      : "You choose its actions afterwards."}
                  </span>
                </span>
              ))}
            </dd>
          </>
        ) : null}
        <dt className="truncate text-muted-foreground">Skills</dt>
        <dd className="min-w-0 break-words">
          {skills.length > 0 ? (
            <span className="font-mono text-xs">
              {skills.map((slug) => `/${slug}`).join(", ")}
            </span>
          ) : (
            <span className="text-muted-foreground">None</span>
          )}
        </dd>
      </dl>

      <label
        className="mt-3 block text-muted-foreground text-xs"
        htmlFor="proposed-bot-instructions"
      >
        Its instructions. It follows these every time it replies. You can change
        them.
      </label>
      {/*
       * Editable, and the whole text stays reachable: a person cannot agree to instructions they
       * were not shown, and now they can also fix the one sentence they would not have agreed to.
       * The count is of what will be saved (trimmed), against the limit the server holds it to.
       */}
      <Textarea
        aria-describedby="proposed-bot-count"
        aria-invalid={over > 0 || empty}
        className="mt-1 max-h-56 min-h-28 overflow-y-auto text-sm"
        disabled={Boolean(sending)}
        id="proposed-bot-instructions"
        onChange={(event) => setEdited(event.target.value)}
        value={instructions}
      />
      <p
        aria-live="polite"
        className={`mt-1 text-right text-xs ${over > 0 || empty ? "text-destructive" : "text-muted-foreground"}`}
        id="proposed-bot-count"
      >
        {empty
          ? "Instructions can't be empty."
          : over > 0
            ? `${count}. Cut ${over.toLocaleString("en-US")} ${over === 1 ? "character" : "characters"} to create it.`
            : count}
      </p>

      <p className="mt-2 text-muted-foreground text-xs">
        {tools?.length
          ? "It starts private. The servers above are added when you create it, with only the actions listed."
          : "It starts private, with no apps. Apps are added on its page afterwards."}
      </p>
      {extra}

      {refusal ? (
        <p className="mt-3 text-destructive text-sm" role="alert">
          {refusal}
        </p>
      ) : null}

      <div className="mt-4 flex justify-end gap-2">
        <Button
          disabled={Boolean(sending)}
          onClick={() => void decline()}
          size="sm"
          variant="outline"
        >
          {sending === "decline" ? "…" : "Don't create"}
        </Button>
        <Button
          disabled={Boolean(sending) || over > 0 || empty}
          onClick={() => void make()}
          size="sm"
        >
          {sending === "create" ? "Creating…" : "Create it"}
        </Button>
      </div>
    </GalleryFrame>
  );
}

function titleFor(
  name: string | undefined,
  clashes: { title: string } | undefined,
): string {
  const called = name?.trim() ? name.trim() : "a new Bot";
  return clashes ? `Create ${called}, again` : `Create ${called}`;
}

/**
 * Where the next step happens.
 *
 * The profile rather than a channel, because it is the screen that answers both remaining questions
 * — what this coworker may reach, and whether anybody else can see it — and it carries the control
 * that opens a conversation.
 */
function TalkToIt({
  agentId,
  name,
}: {
  agentId: string;
  name: string | undefined;
}) {
  return (
    <Link
      className="mt-2 inline-block text-sm underline underline-offset-4"
      params={{ agentId }}
      to="/bots/$agentId"
    >
      Open {name?.trim() || "the Bot"}
    </Link>
  );
}

/**
 * A proposal that cannot be created as written.
 *
 * Answered rather than shown as a question, because there is nothing for the person to decide: the
 * fields are wrong in a way the model can fix, and the problems name their field so it can. The card
 * still appears, so the transcript has no silent gap where a coworker was nearly made.
 */
function Unwritable({
  problems,
  respond,
}: {
  problems: string[];
  respond: (result: unknown) => Promise<void>;
}) {
  /**
   * Answered once, guarded by a ref rather than by the dependency list.
   *
   * `problems` is rebuilt from the arguments on every render and the grant queries behind this card
   * poll, so a value-equal array arrives as a new identity every few seconds. Left to the deps, this
   * would answer the same tool call again on each of them.
   */
  const answered = useRef(false);
  useEffect(() => {
    if (answered.current) return;
    answered.current = true;
    void answer(respond, botCardAnswer.unwritable(problems));
  }, [problems, respond]);

  return (
    <GalleryFrame
      action={<Badge tone="neutral">Not created</Badge>}
      title="Create a Bot"
    >
      <p className="text-sm">
        This Bot couldn't be created as written. It's being rewritten.
      </p>
    </GalleryFrame>
  );
}

/**
 * Answering, with a failure to answer swallowed deliberately.
 *
 * The only way `respond` rejects is a run that has already ended — a reload, a stop, a card answered
 * in another tab — and in every one of those the write has already happened or already not happened.
 * Throwing here would surface a React error over a decision the person has finished making.
 */
async function answer(
  respond: (result: unknown) => Promise<void>,
  text: string,
): Promise<void> {
  try {
    await respond(text);
  } catch {
    // The run this card belonged to is gone. Nothing further to do.
  }
}
