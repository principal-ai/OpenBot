import {
  IconChevronRight,
  IconCpu,
  IconDeviceDesktop,
  IconEye,
  IconId,
  IconNotes,
  IconPlugConnected,
  IconShieldCheck,
  IconTag,
  IconTextCaption,
  IconWorld,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Fragment, useState } from "react";
import type { ZodType } from "zod";
import { CallbackTokenPanel } from "@/components/agents/callback-token-panel";
import { BusinessComputerLink } from "@/components/edition/team-features-dialog";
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
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  type AgentFormValues,
  agentFormSchema,
  INSTRUCTIONS_MAX_SHOWN,
  profileUpdateInput,
  ROLE_DESCRIPTION_MAX,
} from "@/lib/agents/form";
import { BROWSER_OFF, BROWSER_ON } from "@/lib/agents/browser";
import {
  ISOLATED_MAKING_PUBLIC,
  ISOLATED_PUBLIC_SHARES_LOGINS,
  ISOLATION_GONE,
  ISOLATION_NOT_ALLOWED,
  ISOLATION_UNAVAILABLE,
  ISOLATION_WITHDRAWN,
  isolatedExplained,
} from "@/lib/agents/isolation";
import { updateAgentMutationOptions } from "@/lib/agents/mutations";
import {
  type AgentProfile,
  agentCapabilitiesQueryOptions,
} from "@/lib/agents/queries";
import { shownSubtitle } from "@/lib/agents/subtitle";
import { isComposing } from "@/lib/composing";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { myCapabilitiesQueryOptions } from "@/lib/enterprise/queries";
import { modelCatalogueQueryOptions } from "@/lib/models/queries";
import { queryClient } from "@/query-client";

type TextField = "name" | "title" | "roleDescription" | "instructions";

const TEXT_FIELDS: {
  field: TextField;
  label: string;
  icon: typeof IconId;
  multiline?: boolean;
}[] = [
  { field: "name", label: "Name", icon: IconId },
  { field: "title", label: "Title", icon: IconTag },
  {
    field: "roleDescription",
    // Not "Role": beside "Title" it read as a second job title. People see it on the Bot's page,
    // and the Bot is told it first, before the row below.
    label: "What it does",
    icon: IconTextCaption,
    multiline: true,
  },
  {
    // What the Bot is told beyond what it does, which may run far longer. Only somebody who may
    // change the Bot is sent them, so nobody else has this row. See `AgentProfile.instructions`.
    field: "instructions",
    label: "Instructions",
    icon: IconNotes,
    multiline: true,
  },
];

/** Said on the Instructions row of a Bot that has none. */
const NO_INSTRUCTIONS = "None yet. It works from what it does.";

/** Said under the box each multiline text is edited in. */
const TEXT_HINTS: Partial<Record<TextField, string>> = {
  roleDescription: `People see this on its page, and Principal AI reads it to choose a Bot. Up to ${ROLE_DESCRIPTION_MAX.toLocaleString("en-US")} characters.`,
  instructions: `Only the Bot reads these, after what it does. Up to ${INSTRUCTIONS_MAX_SHOWN} characters.`,
};

const TEXT_SCHEMAS: Record<TextField, ZodType<string>> = {
  name: agentFormSchema.shape.name,
  title: agentFormSchema.shape.title,
  roleDescription: agentFormSchema.shape.roleDescription,
  instructions: agentFormSchema.shape.instructions.unwrap(),
};

/** Who a Bot is and where it runs. Editable by whoever may manage it; read-only for everyone else. */
export function SetupSections({ agent }: { agent: AgentProfile }) {
  // One person and one shared computer: nobody to see a Bot, and no computer of its own to give it.
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const update = useMutation(updateAgentMutationOptions(queryClient));
  const [editing, setEditing] = useState<TextField | null>(null);
  const save = (patch: Partial<AgentFormValues>) =>
    update.mutateAsync({
      agentId: agent.id,
      input: profileUpdateInput(agent, patch),
    });
  const open = TEXT_FIELDS.find((entry) => entry.field === editing);
  /*
   * The subtitle as a person reads it everywhere else (lib/agents/subtitle.ts). Saved back unchanged,
   * it stays as stored: the Bot is told the stored subtitle, and a save of the shown wording would
   * change that.
   */
  const shown = (field: TextField) =>
    field === "title" ? shownSubtitle(agent.title) : agent[field];
  const saveText = (field: TextField, value: string) =>
    save({
      [field]:
        field === "title" && value === shownSubtitle(agent.title)
          ? agent.title
          : value,
    });
  const fields = TEXT_FIELDS.filter(
    ({ field }) =>
      field !== "instructions" || typeof agent.instructions === "string",
  );

  return (
    <>
      <PageSection title="Identity">
        <PageRows>
          {fields.map(({ field, label, icon: Icon }, index) => (
            <Fragment key={field}>
              {index > 0 ? <Separator /> : null}
              <Item
                render={
                  agent.canManage ? (
                    <button onClick={() => setEditing(field)} type="button" />
                  ) : undefined
                }
                size="sm"
              >
                <ItemMedia variant="icon">
                  <Icon />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{label}</ItemTitle>
                  <ItemDescription>
                    {shown(field) ||
                      (field === "instructions" ? NO_INSTRUCTIONS : "")}
                  </ItemDescription>
                </ItemContent>
                {agent.canManage ? (
                  <ItemActions>
                    <IconChevronRight className="size-4 text-muted-foreground" />
                  </ItemActions>
                ) : null}
              </Item>
            </Fragment>
          ))}
          {personal ? (
            <>
              <Separator />
              <Item size="sm">
                <ItemContent>
                  <BusinessComputerLink />
                </ItemContent>
              </Item>
            </>
          ) : (
            <>
              <Separator />
              <VisibilityRow
                agent={agent}
                onSave={(visibility) => save({ visibility })}
              />
              <Separator />
              <IsolatedRow
                agent={agent}
                onSave={(isolated) => save({ isolated })}
              />
              <Separator />
              <BrowserRow
                agent={agent}
                onSave={(browser) => save({ browser })}
              />
            </>
          )}
          {agent.runsOnOpenBotModel ? (
            <>
              <Separator />
              <ModelRow agent={agent} onSave={(model) => save({ model })} />
            </>
          ) : null}
          {agent.systemOwned ? (
            <>
              <Separator />
              <Item size="sm">
                <ItemMedia variant="icon">
                  <IconShieldCheck />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>System owned</ItemTitle>
                  <ItemDescription>
                    Comes with Principal AI. It doesn't belong to a person.
                  </ItemDescription>
                </ItemContent>
              </Item>
            </>
          ) : null}
        </PageRows>
      </PageSection>
      <ConnectionSection agent={agent} />
      {open ? (
        <EditTextDialog
          hint={TEXT_HINTS[open.field]}
          label={open.label}
          multiline={open.multiline ?? false}
          onClose={() => setEditing(null)}
          onSave={(value) => saveText(open.field, value)}
          schema={TEXT_SCHEMAS[open.field]}
          value={shown(open.field) ?? ""}
        />
      ) : null}
    </>
  );
}

/** Two named choices that write on pick: no draft worth holding, so no dialog. */
function VisibilityRow({
  agent,
  onSave,
}: {
  agent: AgentProfile;
  onSave: (visibility: AgentProfile["visibility"]) => Promise<unknown>;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Item size="sm">
      <ItemMedia variant="icon">
        <IconEye />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>Visibility</ItemTitle>
        <ItemDescription>
          {error ??
            (agent.visibility === "private"
              ? agent.isolationActive
                ? `Only you can see it and start conversations with it. ${ISOLATED_MAKING_PUBLIC}`
                : "Only you can see it and start conversations with it."
              : agent.isolationActive
                ? `Everyone on Principal AI can find and use it. ${ISOLATED_PUBLIC_SHARES_LOGINS}`
                : "Everyone on Principal AI can find and use it.")}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        {agent.canManage ? (
          <Select
            disabled={saving}
            // The label map, so the closed trigger says "Private" rather than the raw value.
            items={{ private: "Private", public: "Public" }}
            onValueChange={async (next) => {
              if (next === agent.visibility) return;
              setError(null);
              setSaving(true);
              try {
                await onSave(next as AgentProfile["visibility"]);
              } catch (failure) {
                setError(
                  failure instanceof Error
                    ? failure.message
                    : "Couldn't save. Try again.",
                );
              } finally {
                setSaving(false);
              }
            }}
            value={agent.visibility}
          >
            <SelectTrigger className="w-28">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="private">Private</SelectItem>
              <SelectItem value="public">Public</SelectItem>
            </SelectContent>
          </Select>
        ) : (
          <span className="text-muted-foreground text-sm">
            {agent.visibility === "private" ? "Private" : "Public"}
          </span>
        )}
      </ItemActions>
    </Item>
  );
}

/** The Select value for "no model of its own", since a model id is never this. */
const DEFAULT_MODEL = "__default__";

/**
 * The model the Bot answers on when nobody picked one for the conversation: a choice that writes
 * on pick, like Visibility's.
 *
 * Offered only for a Bot whose model is this deployment's to decide, and only from the models a
 * person could pick in a conversation. A person's own pick for a conversation still wins over it.
 * A model the Bot was given that is no longer offered stays listed, marked, because the Bot keeps
 * it and runs on the default until it is offered again.
 */
function ModelRow({
  agent,
  onSave,
}: {
  agent: AgentProfile;
  onSave: (model: string) => Promise<unknown>;
}) {
  const { data: catalogue } = useQuery(modelCatalogueQueryOptions());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const models = catalogue?.models ?? [];
  const fallback = models.find((model) => model.id === catalogue?.default);
  const fallbackLabel = fallback?.label ?? catalogue?.default;
  const defaultLabel = fallbackLabel ? `Default (${fallbackLabel})` : "Default";
  const own = agent.model ?? null;
  const offered = own !== null && models.some((model) => model.id === own);
  const items: Record<string, string> = {
    [DEFAULT_MODEL]: defaultLabel,
    ...Object.fromEntries(models.map((model) => [model.id, model.label])),
    ...(own !== null && !offered ? { [own]: `${own} (not available)` } : {}),
  };
  const summary =
    own === null
      ? "Answers on the default model unless somebody picks another in a conversation."
      : offered
        ? "Answers on this model unless somebody picks another in a conversation."
        : `This model isn't available now, so it answers on ${fallbackLabel ?? "the default"}.`;

  return (
    <Item size="sm">
      <ItemMedia variant="icon">
        <IconCpu />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>Model</ItemTitle>
        <ItemDescription className="line-clamp-none">
          {error ?? summary}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        {agent.canManage && catalogue ? (
          <Select
            disabled={saving}
            // The label map, so the closed trigger says the model's name rather than its id.
            items={items}
            onValueChange={async (next) => {
              const model = next === DEFAULT_MODEL ? "" : String(next);
              if (model === (own ?? "")) return;
              setError(null);
              setSaving(true);
              try {
                await onSave(model);
              } catch (failure) {
                setError(
                  failure instanceof Error
                    ? failure.message
                    : "Couldn't save. Try again.",
                );
              } finally {
                setSaving(false);
              }
            }}
            value={own ?? DEFAULT_MODEL}
          >
            <SelectTrigger className="w-48">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Object.entries(items).map(([id, label]) => (
                <SelectItem key={id} value={id}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <span className="text-muted-foreground text-sm">
            {own === null ? defaultLabel : (items[own] ?? own)}
          </span>
        )}
      </ItemActions>
    </Item>
  );
}

/**
 * Whether it has a computer of its own: a switch that writes when flipped, like Visibility's choice.
 *
 * The switch shows what the owner asked for. What is actually happening is the description, decided
 * by the server: a Bot whose owner lost "Isolated Bots" keeps its tick, runs on their shared computer,
 * and says so here, so that an administrator giving the switch back restores it without anybody
 * touching the Bot.
 *
 * Turning it off is never refused, so the switch stays live for an isolated Bot even where it could
 * not be turned back on. Turning it on is offered only where the deployment can make the computer
 * and the person holds the switch; anywhere else the row says which of the two is missing.
 */
function IsolatedRow({
  agent,
  onSave,
}: {
  agent: AgentProfile;
  onSave: (isolated: boolean) => Promise<unknown>;
}) {
  const { data: capabilities } = useQuery(agentCapabilitiesQueryOptions());
  const { data: mine } = useQuery(myCapabilitiesQueryOptions());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const available = capabilities?.isolationAvailable ?? false;
  const allowed = mine?.capabilities.isolatedComputers !== false;
  const isPublic = agent.visibility === "public";
  // A Bot that comes with Principal AI belongs to nobody, and the switch is a person's.
  const editable =
    agent.canManage &&
    !agent.systemOwned &&
    (agent.isolated || (available && allowed));

  const summary = agent.systemOwned
    ? "Comes with Principal AI, so it runs on the computer of whoever is using it."
    : agent.isolated
      ? agent.isolationActive
        ? isolatedExplained(isPublic)
        : agent.isolationOffReason === "admin"
          ? ISOLATION_WITHDRAWN
          : agent.isolationOffReason === "deployment"
            ? ISOLATION_GONE
            : sharedSummary(isPublic)
      : !available
        ? ISOLATION_UNAVAILABLE
        : !allowed && agent.canManage
          ? ISOLATION_NOT_ALLOWED
          : sharedSummary(isPublic);

  return (
    <Item size="sm">
      <ItemMedia variant="icon">
        <IconDeviceDesktop />
      </ItemMedia>
      <ItemContent>
        <ItemTitle id={`isolated-${agent.id}`}>Isolated</ItemTitle>
        <ItemDescription className="line-clamp-none">
          {error ?? summary}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        {agent.canManage && !agent.systemOwned ? (
          <Switch
            aria-labelledby={`isolated-${agent.id}`}
            checked={agent.isolated}
            disabled={saving || !editable}
            onCheckedChange={async (next) => {
              setError(null);
              setSaving(true);
              try {
                await onSave(next);
              } catch (failure) {
                setError(
                  failure instanceof Error
                    ? failure.message
                    : "Couldn't save. Try again.",
                );
              } finally {
                setSaving(false);
              }
            }}
          />
        ) : (
          <span className="text-muted-foreground text-sm">
            {agent.isolated ? "On" : "Off"}
          </span>
        )}
      </ItemActions>
    </Item>
  );
}

/**
 * Whether the Bot is given the browser on its computer.
 *
 * On for every Bot unless somebody turns it off. A Bot that only reads code and runs commands has
 * no use for one, and without it the Bot is never offered a page to open, read or act on.
 */
function BrowserRow({
  agent,
  onSave,
}: {
  agent: AgentProfile;
  onSave: (browser: boolean) => Promise<unknown>;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const editable = agent.canManage && !agent.systemOwned;
  return (
    <Item size="sm">
      <ItemMedia variant="icon">
        <IconWorld />
      </ItemMedia>
      <ItemContent>
        <ItemTitle id={`browser-${agent.id}`}>Browser</ItemTitle>
        <ItemDescription className="line-clamp-none">
          {error ?? (agent.browser ? BROWSER_ON : BROWSER_OFF)}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        {editable ? (
          <Switch
            aria-labelledby={`browser-${agent.id}`}
            checked={agent.browser}
            disabled={saving}
            onCheckedChange={async (next) => {
              setError(null);
              setSaving(true);
              try {
                await onSave(next);
              } catch (failure) {
                setError(
                  failure instanceof Error
                    ? failure.message
                    : "Couldn't save. Try again.",
                );
              } finally {
                setSaving(false);
              }
            }}
          />
        ) : (
          <span className="text-muted-foreground text-sm">
            {agent.browser ? "On" : "Off"}
          </span>
        )}
      </ItemActions>
    </Item>
  );
}

/** Where a Bot without a computer of its own runs: on the computer of whoever is using it. */
function sharedSummary(isPublic: boolean): string {
  return isPublic
    ? "Runs on the computer of whoever is using it."
    : "Runs on your computer, alongside your other Bots.";
}

/**
 * One text field in a dialog, validated against the same limits the server enforces. Enter saves a
 * single-line field — but not the Enter that confirms a composed character, which would save the
 * value before the person finished typing it.
 */
function EditTextDialog({
  label,
  hint,
  value,
  multiline,
  schema,
  onSave,
  onClose,
}: {
  label: string;
  /** What the text is for and how long it may be, under the box. */
  hint?: string;
  value: string;
  multiline: boolean;
  schema: ZodType<string>;
  onSave: (value: string) => Promise<unknown>;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(value);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    const parsed = schema.safeParse(draft);
    if (!parsed.success) {
      setError(
        parsed.error.issues[0]?.message ?? "Check this field and try again.",
      );
      return;
    }
    setSaving(true);
    try {
      await onSave(parsed.data);
      onClose();
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Couldn't save. Try again.",
      );
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog onOpenChange={(next) => !next && onClose()} open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{label}</DialogTitle>
        </DialogHeader>
        <DialogBody className="mt-4 grid gap-2">
          {multiline ? (
            <Textarea
              aria-label={label}
              autoFocus
              // The box grows with its text, and instructions may run to pages: it scrolls past
              // half the window so Save stays on screen.
              className="max-h-[50vh] overflow-y-auto"
              onChange={(event) => setDraft(event.target.value)}
              rows={5}
              value={draft}
            />
          ) : (
            <Input
              aria-label={label}
              autoFocus
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !isComposing(event)) {
                  event.preventDefault();
                  void submit();
                }
              }}
              value={draft}
            />
          )}
          {hint ? (
            <p className="text-muted-foreground text-sm">{hint}</p>
          ) : null}
          {error ? (
            <p className="text-destructive text-sm" role="alert">
              {error}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button
            disabled={saving}
            onClick={onClose}
            size="sm"
            variant="outline"
          >
            Cancel
          </Button>
          <Button disabled={saving} onClick={() => void submit()} size="sm">
            {saving ? "Saving…" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Where it runs. A built-in Bot runs on the deployment's own Bot, whose process already holds the
 * deployment's tool credential, so there is nothing to show but that sentence.
 */
function ConnectionSection({ agent }: { agent: AgentProfile }) {
  const builtIn = !agent.endpoint || agent.builtIn;
  return (
    <PageSection title="Connection">
      <PageRows>
        <Item size="sm">
          <ItemMedia variant="icon">
            <IconPlugConnected />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>{builtIn ? "Built in" : "Agent URL"}</ItemTitle>
            <ItemDescription
              className={
                builtIn ? undefined : "line-clamp-none break-all font-mono"
              }
            >
              {builtIn
                ? "Runs inside Principal AI. There's nothing to connect."
                : agent.endpoint}
            </ItemDescription>
          </ItemContent>
        </Item>
      </PageRows>
      {!builtIn && agent.canManage ? (
        <CallbackTokenPanel
          agentId={agent.id}
          hasToken={agent.hasCallbackToken}
          fromOpenBot={agent.keyFromOpenBot === true}
        />
      ) : null}
    </PageSection>
  );
}
