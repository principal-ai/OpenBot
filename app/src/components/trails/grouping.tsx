import {
  IconAlertTriangle,
  IconArrowsShuffle,
  IconBolt,
  IconBug,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconCopy,
  IconExternalLink,
  IconMap2,
  IconPlus,
  IconRoute,
  IconSearch,
  IconSparkles,
} from "@tabler/icons-react";
import { Fragment, lazy, Suspense, useMemo, useState } from "react";
import { PageEmpty, PageRows, PageShell } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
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
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { isDark, LAYER_COLORS, type MapLayer, OTHER } from "./map-colors";

const RepoMap = lazy(() => import("./repo-map"));

/*
 * The review screen for how trails are grouped.
 *
 * A subsystem model is the group a trail is stored in. Kind of change, merge date and author are
 * fields on the trail, so they are filters over the same view and never a second set of groups.
 *
 * Every edit is kept in this component and nowhere else. "Copy changes" hands the result over as
 * JSON, which is the answer key the automatic sorting is then measured against.
 */

export type TrailKind = "bug-fix" | "feature" | "refactor" | "performance";

export type GroupedTrail = {
  id: string;
  pr: number;
  url: string;
  title: string;
  description: string;
  /** ISO time the pull request was merged. */
  mergedAt: string;
  /** The pull request author's GitHub login. */
  author: string;
  /** The titles of the flows in the trail. */
  flows: string[];
  /** The files the trail's functions and steps are in, as paths in the repository. */
  files: string[];
  functions: string[];
  /** The subsystem model's id, or `none-of-these` when no model fit. */
  model: string;
  /** How sure the automatic sorting was of `model`, from 0 to 1. */
  confidence: number;
  runnerUp?: { model: string; probability: number };
  kind: TrailKind;
  kindConfidence: number;
};

export type SubsystemModel = { id: string; name?: string; description: string };

export type RepoGrouping = {
  repo: string;
  models: SubsystemModel[];
  trails: GroupedTrail[];
};

export type GroupingChange =
  | { type: "move"; trail: string; from: string; to: string }
  | { type: "edit"; model: string; name: string; description: string }
  | { type: "merge"; from: string; into: string }
  | { type: "add"; model: string; name: string; description: string };

export type GroupingFilters = {
  kind: TrailKind | "all";
  /** Merged in the last this many days, or 0 for any time. */
  days: 0 | 7 | 30;
  author: string;
  /** Only the trails the automatic sorting was unsure of. */
  unsure: boolean;
};

/** Under this, a trail is flagged for a person to look at. */
const SURE = 0.8;
const NONE = "none-of-these";
const ALL = "all";

const KINDS: Record<TrailKind, { label: string; icon: typeof IconBug }> = {
  "bug-fix": { label: "Bug fix", icon: IconBug },
  feature: { label: "Feature", icon: IconSparkles },
  refactor: { label: "Refactor", icon: IconArrowsShuffle },
  performance: { label: "Performance", icon: IconBolt },
};

const PERIODS = { 0: "Any time", 7: "Last 7 days", 30: "Last 30 days" };

const NO_FILTERS: GroupingFilters = {
  kind: ALL,
  days: 0,
  author: ALL,
  unsure: false,
};

type Draft = {
  models: Required<SubsystemModel>[];
  /** Trail id to model id. */
  filed: Record<string, string>;
  changes: GroupingChange[];
};

function nameFromId(id: string) {
  const words = id.replaceAll("-", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function idFromName(name: string, taken: string[]) {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "model";
  let id = base;
  for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`;
  return id;
}

function startDraft(repo: RepoGrouping): Draft {
  return {
    models: repo.models.map((model) => ({
      ...model,
      name: model.name ?? nameFromId(model.id),
    })),
    filed: Object.fromEntries(repo.trails.map((t) => [t.id, t.model])),
    changes: [],
  };
}

const percent = (value: number) => `${Math.round(value * 100)}%`;

const day = new Intl.DateTimeFormat("en", { day: "numeric", month: "short" });

export function TrailGrouping({
  repos,
  files,
  filters: initialFilters,
  open: initiallyOpen = [],
  now = Date.now(),
  onChanges,
}: {
  repos: RepoGrouping[];
  /**
   * The files to draw as a map, by repository: each path and its size in bytes. A repository
   * without an entry gets no map.
   */
  files?: Record<string, Record<string, number>>;
  /** The filters the screen opens with. */
  filters?: Partial<GroupingFilters>;
  /** The ids of the models that start open. */
  open?: string[];
  /** The time "Last 7 days" counts back from. */
  now?: number;
  onChanges?: (repo: string, changes: GroupingChange[]) => void;
}) {
  const [repoName, setRepoName] = useState(repos[0]?.repo ?? "");
  const [drafts, setDrafts] = useState<Record<string, Draft>>(() =>
    Object.fromEntries(repos.map((repo) => [repo.repo, startDraft(repo)])),
  );
  const [filters, setFilters] = useState<GroupingFilters>({
    ...NO_FILTERS,
    ...initialFilters,
  });
  const [openTrail, setOpenTrail] = useState<string | null>(null);
  const [openModel, setOpenModel] = useState<string | "new" | null>(null);
  const [copied, setCopied] = useState(false);
  /** The models whose trails are showing. Every model starts closed. */
  const [expanded, setExpanded] = useState<Set<string>>(
    () => new Set(initiallyOpen),
  );
  const toggle = (id: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  /** The one model the map shows, or `null` for all of them. */
  const [onMap, setOnMap] = useState<string | null>(null);

  const repo = repos.find((candidate) => candidate.repo === repoName);
  const draft = drafts[repoName];

  /*
   * A model keeps its colour whatever the filters hide, so colours are given once, from the trails
   * as they arrived: the eight models that touch the most files get a hue, the rest share one.
   */
  const hues = useMemo(() => {
    const count = new Map<string, Set<string>>();
    for (const trail of repo?.trails ?? []) {
      const set = count.get(trail.model) ?? new Set<string>();
      for (const file of trail.files) set.add(file);
      count.set(trail.model, set);
    }
    return [...count.entries()]
      .sort((a, b) => b[1].size - a[1].size)
      .slice(0, LAYER_COLORS.light.length)
      .map(([id]) => id);
  }, [repo]);

  const authors = useMemo(
    () => [...new Set(repo?.trails.map((t) => t.author) ?? [])].sort(),
    [repo],
  );

  if (!repo || !draft) {
    return (
      <PageShell
        description="Review how trails are sorted into subsystem models."
        title="Trail groups"
      >
        <PageEmpty icon={IconRoute} title="No trails yet">
          Trails appear here after the Trail Builder publishes them.
        </PageEmpty>
      </PageShell>
    );
  }

  const update = (next: Draft) => {
    setDrafts((all) => ({ ...all, [repoName]: next }));
    setCopied(false);
    onChanges?.(repoName, next.changes);
  };

  const modelName = (id: string) =>
    id === NONE
      ? "No model fits"
      : (draft.models.find((model) => model.id === id)?.name ?? nameFromId(id));

  const filtering =
    filters.kind !== ALL ||
    filters.days !== 0 ||
    filters.author !== ALL ||
    filters.unsure;

  /** A trail a person moved is settled, whatever the automatic sorting thought. */
  const unsure = (trail: GroupedTrail) =>
    trail.confidence < SURE && draft.filed[trail.id] === trail.model;

  const shown = repo.trails.filter(
    (trail) =>
      (filters.kind === ALL || trail.kind === filters.kind) &&
      (filters.author === ALL || trail.author === filters.author) &&
      (filters.days === 0 ||
        now - Date.parse(trail.mergedAt) <= filters.days * 86_400_000) &&
      (!filters.unsure || unsure(trail)),
  );

  const groups = [
    ...draft.models.map((model) => ({
      id: model.id,
      name: model.name,
      description: model.description,
    })),
    {
      id: NONE,
      name: "No model fits",
      description:
        "These trails match none of the models. Move each one, or add a model for it.",
    },
  ]
    .map((group) => ({
      ...group,
      trails: shown.filter((trail) => draft.filed[trail.id] === group.id),
      total: repo.trails.filter((trail) => draft.filed[trail.id] === group.id)
        .length,
      /** When the newest trail in the model was merged, whatever the filters hide. */
      latest: repo.trails
        .filter((trail) => draft.filed[trail.id] === group.id)
        .reduce(
          (latest, trail) => Math.max(latest, Date.parse(trail.mergedAt)),
          0,
        ),
    }))
    // An empty model is worth seeing. An empty "No model fits", or a model the filters emptied, is not.
    .filter((group) =>
      group.id === NONE || filtering ? group.trails.length > 0 : true,
    );
  // Most recent activity first. A model with no trails has none, and "No model fits" is always last.
  groups.sort(
    (a, b) =>
      Number(a.id === NONE) - Number(b.id === NONE) || b.latest - a.latest,
  );

  const copy = async () => {
    const result = {
      repo: repoName,
      models: draft.models,
      trails: draft.filed,
      changes: draft.changes,
    };
    await navigator.clipboard.writeText(JSON.stringify(result, null, 2));
    setCopied(true);
  };

  const mode = isDark() ? "dark" : "light";
  const colorOf = (id: string) => {
    const slot = hues.indexOf(id);
    return slot === -1 ? OTHER[mode] : LAYER_COLORS[mode][slot];
  };
  const repoFiles = files?.[repoName];
  const layers: MapLayer[] = groups
    .map((group) => ({
      id: group.id,
      name: group.name,
      // Shown alone, a model without a hue of its own borrows the first one so it stands out.
      color:
        onMap === group.id && !hues.includes(group.id)
          ? LAYER_COLORS[mode][0]
          : colorOf(group.id),
      files: [...new Set(group.trails.flatMap((item) => item.files))],
    }))
    .filter((layer) => layer.files.length > 0);
  const shownOnMap = layers.some((layer) => layer.id === onMap) ? onMap : null;

  const trail = repo.trails.find((candidate) => candidate.id === openTrail);
  const model = draft.models.find((candidate) => candidate.id === openModel);
  const unsureCount = repo.trails.filter(unsure).length;

  const filterBar = (
    <div className="flex flex-col gap-3">
      <div className="flex flex-row flex-wrap items-center gap-2">
        {repos.length > 1 ? (
          <Select
            onValueChange={(value) => setRepoName(String(value))}
            value={repoName}
          >
            <SelectTrigger aria-label="Repository" size="sm">
              <SelectValue>{repoName}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {repos.map((candidate) => (
                  <SelectItem key={candidate.repo} value={candidate.repo}>
                    {candidate.repo}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        ) : null}
        <Select
          onValueChange={(value) =>
            setFilters({ ...filters, kind: value as GroupingFilters["kind"] })
          }
          value={filters.kind}
        >
          <SelectTrigger aria-label="Kind of change" size="sm">
            <SelectValue>
              {filters.kind === ALL ? "Any kind" : KINDS[filters.kind].label}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value={ALL}>Any kind</SelectItem>
              {(Object.keys(KINDS) as TrailKind[]).map((kind) => (
                <SelectItem key={kind} value={kind}>
                  {KINDS[kind].label}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
        <Select
          onValueChange={(value) =>
            setFilters({
              ...filters,
              days: Number(value) as GroupingFilters["days"],
            })
          }
          value={String(filters.days)}
        >
          <SelectTrigger aria-label="Merged" size="sm">
            <SelectValue>{PERIODS[filters.days]}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value="0">{PERIODS[0]}</SelectItem>
              <SelectItem value="7">{PERIODS[7]}</SelectItem>
              <SelectItem value="30">{PERIODS[30]}</SelectItem>
            </SelectGroup>
          </SelectContent>
        </Select>
        <Select
          onValueChange={(value) =>
            setFilters({ ...filters, author: String(value) })
          }
          value={filters.author}
        >
          <SelectTrigger aria-label="Author" size="sm">
            <SelectValue>
              {filters.author === ALL ? "Any author" : filters.author}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value={ALL}>Any author</SelectItem>
              {authors.map((author) => (
                <SelectItem key={author} value={author}>
                  {author}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
        <Button
          aria-pressed={filters.unsure}
          onClick={() => setFilters({ ...filters, unsure: !filters.unsure })}
          size="sm"
          type="button"
          variant={filters.unsure ? "secondary" : "outline"}
        >
          <IconAlertTriangle />
          Unsure only
        </Button>
        {filtering ? (
          <span className="text-muted-foreground text-sm">
            {shown.length === 1 ? "1 trail" : `${shown.length} trails`}
          </span>
        ) : null}
      </div>
      {draft.changes.length > 0 ? (
        <div className="flex flex-row items-center justify-between gap-4 rounded-lg bg-muted/50 px-4 py-2">
          <span className="text-sm">
            {draft.changes.length === 1
              ? "You made 1 change. It is not saved yet."
              : `You made ${draft.changes.length} changes. They are not saved yet.`}
          </span>
          <Button onClick={copy} size="sm" type="button" variant="outline">
            {copied ? <IconCheck /> : <IconCopy />}
            {copied ? "Copied" : "Copy changes"}
          </Button>
        </div>
      ) : null}
    </div>
  );

  const map = repoFiles ? (
    /*
     * A canvas with its legend, so it is drawn as its own bordered box. It is not rows, which
     * is why it is not `PageRows`. It fills the height beside the list and stays put while the
     * list scrolls, so a model can be read and seen on the map at once.
     */
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-border bg-card dark:border-transparent">
      <Suspense fallback={<Skeleton className="flex-1 rounded-none" />}>
        <RepoMap
          files={repoFiles}
          layers={
            shownOnMap
              ? layers.filter((layer) => layer.id === shownOnMap)
              : layers
          }
        />
      </Suspense>
      <div className="flex flex-row flex-wrap gap-1 border-border border-t px-3 py-2">
        {layers.map((layer) => (
          <button
            aria-pressed={shownOnMap === layer.id}
            className={cn(
              "flex items-center gap-1.5 rounded-md px-1.5 py-0.5 text-xs outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50",
              shownOnMap === layer.id ? "bg-muted" : null,
              shownOnMap && shownOnMap !== layer.id
                ? "text-muted-foreground"
                : null,
            )}
            key={layer.id}
            onClick={() => setOnMap(shownOnMap === layer.id ? null : layer.id)}
            type="button"
          >
            <span
              aria-hidden
              className="size-2 rounded-full"
              style={{ background: colorOf(layer.id) }}
            />
            {`${layer.name} (${layer.files.length})`}
          </button>
        ))}
      </div>
    </div>
  ) : null;

  const sections = (
    <>
      {groups.length === 0 ? (
        <PageEmpty icon={IconSearch} title="No matches">
          No trail matches these filters.
        </PageEmpty>
      ) : null}

      {groups.length > 0 ? (
        /*
         * One row per model, closed until it is opened, so the whole set of models fits on screen
         * beside the map. Opening a row shows its trails under it, inside the same card.
         */
        <PageRows className="mt-6">
          {groups.map((group, position) => {
            const open = expanded.has(group.id);
            const doubts = group.trails.filter(unsure).length;
            return (
              <Fragment key={group.id}>
                {position > 0 ? <Separator /> : null}
                <Item
                  render={
                    <button
                      aria-expanded={open}
                      className="text-left"
                      onClick={() => toggle(group.id)}
                      type="button"
                    />
                  }
                  size="sm"
                >
                  <ItemMedia variant="icon">
                    {repoFiles ? (
                      <span
                        aria-hidden
                        className="size-2.5 rounded-full"
                        style={{ background: colorOf(group.id) }}
                      />
                    ) : (
                      <IconRoute />
                    )}
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>{group.name}</ItemTitle>
                    <ItemDescription>{group.description}</ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    {doubts > 0 ? (
                      <span className="flex items-center gap-1 text-muted-foreground text-sm">
                        <IconAlertTriangle className="size-4" />
                        {`${doubts} unsure`}
                      </span>
                    ) : null}
                    <span className="text-muted-foreground text-sm tabular-nums">
                      {filtering
                        ? `${group.trails.length} of ${group.total}`
                        : group.total === 1
                          ? "1 trail"
                          : `${group.total} trails`}
                      {group.latest > 0
                        ? ` · ${day.format(new Date(group.latest))}`
                        : ""}
                    </span>
                    {open ? (
                      <IconChevronDown className="size-4 text-muted-foreground" />
                    ) : (
                      <IconChevronRight className="size-4 text-muted-foreground" />
                    )}
                  </ItemActions>
                </Item>
                {open ? (
                  <div className="bg-muted/40">
                    <Separator />
                    <div className="flex flex-row items-center justify-between gap-2 px-4 pt-3 pb-1">
                      <span className="text-muted-foreground text-sm">
                        {group.trails.length === 0
                          ? "No trails. Move a trail here, or merge this model into another one."
                          : null}
                      </span>
                      <div className="flex flex-row items-center gap-2">
                        {repoFiles && group.trails.length > 0 ? (
                          <Button
                            aria-pressed={shownOnMap === group.id}
                            onClick={() =>
                              setOnMap(
                                shownOnMap === group.id ? null : group.id,
                              )
                            }
                            size="sm"
                            type="button"
                            variant={
                              shownOnMap === group.id ? "secondary" : "ghost"
                            }
                          >
                            <IconMap2 />
                            {shownOnMap === group.id
                              ? "Show all on map"
                              : "Show on map"}
                          </Button>
                        ) : null}
                        {group.id === NONE ? null : (
                          <Button
                            onClick={() => setOpenModel(group.id)}
                            size="sm"
                            type="button"
                            variant="outline"
                          >
                            Edit
                          </Button>
                        )}
                      </div>
                    </div>
                    {group.trails.map((item, index) => {
                      const Kind = KINDS[item.kind].icon;
                      return (
                        <Fragment key={item.id}>
                          {index > 0 ? <Separator /> : null}
                          <Item
                            render={
                              <button
                                className="text-left"
                                onClick={() => setOpenTrail(item.id)}
                                type="button"
                              />
                            }
                            size="sm"
                          >
                            <ItemMedia variant="icon">
                              <Kind />
                            </ItemMedia>
                            <ItemContent>
                              <ItemTitle>{item.title}</ItemTitle>
                              <ItemDescription>
                                {`#${item.pr} · ${KINDS[item.kind].label} · Merged ${day.format(new Date(item.mergedAt))} · ${item.author}`}
                              </ItemDescription>
                            </ItemContent>
                            <ItemActions>
                              {unsure(item) ? (
                                <span className="flex items-center gap-1 text-muted-foreground text-sm">
                                  <IconAlertTriangle className="size-4" />
                                  {`${percent(item.confidence)} sure`}
                                </span>
                              ) : null}
                              <IconChevronRight className="size-4 text-muted-foreground" />
                            </ItemActions>
                          </Item>
                        </Fragment>
                      );
                    })}
                  </div>
                ) : null}
              </Fragment>
            );
          })}
        </PageRows>
      ) : null}
    </>
  );

  return (
    <PageShell
      action={
        <Button onClick={() => setOpenModel("new")} size="lg" type="button">
          <IconPlus />
          New model
        </Button>
      }
      description={`Review how ${repo.trails.length} trails are sorted into ${draft.models.length} subsystem models. Principal AI was unsure about ${unsureCount === 1 ? "1 trail" : `${unsureCount} trails`}.`}
      title="Trail groups"
      width={map ? "full" : "prose"}
    >
      {map ? (
        /*
         * Two columns, which no other configuration screen has: the list on the left scrolls, and
         * the map on the right keeps its place. Reviewing a group means reading its trails and
         * seeing where they land in the repository together, and stacked they are a screen apart.
         */
        <div className="flex min-h-0 flex-1 flex-row gap-6 px-4 pb-4">
          <div className="min-h-0 max-w-3xl basis-1/2 overflow-y-auto pr-2 pb-12">
            {filterBar}
            {sections}
          </div>
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">{map}</div>
        </div>
      ) : (
        <>
          {filterBar}
          {sections}
        </>
      )}

      {trail ? (
        <TrailDialog
          filed={draft.filed[trail.id] ?? NONE}
          modelName={modelName}
          models={draft.models}
          onClose={() => setOpenTrail(null)}
          onMove={(to) => {
            const from = draft.filed[trail.id] ?? NONE;
            update({
              ...draft,
              filed: { ...draft.filed, [trail.id]: to },
              changes: [
                ...draft.changes,
                { type: "move", trail: trail.id, from, to },
              ],
            });
            setOpenTrail(null);
          }}
          trail={trail}
        />
      ) : null}

      {openModel === "new" || model ? (
        <ModelDialog
          model={model}
          onClose={() => setOpenModel(null)}
          onSave={({ name, description, mergeInto }) => {
            if (!model) {
              const id = idFromName(
                name,
                draft.models.map((existing) => existing.id),
              );
              update({
                ...draft,
                models: [...draft.models, { id, name, description }],
                changes: [
                  ...draft.changes,
                  { type: "add", model: id, name, description },
                ],
              });
            } else if (mergeInto) {
              update({
                models: draft.models.filter(
                  (existing) => existing.id !== model.id,
                ),
                filed: Object.fromEntries(
                  Object.entries(draft.filed).map(([id, filed]) => [
                    id,
                    filed === model.id ? mergeInto : filed,
                  ]),
                ),
                changes: [
                  ...draft.changes,
                  { type: "merge", from: model.id, into: mergeInto },
                ],
              });
            } else {
              update({
                ...draft,
                models: draft.models.map((existing) =>
                  existing.id === model.id
                    ? { ...existing, name, description }
                    : existing,
                ),
                changes: [
                  ...draft.changes,
                  { type: "edit", model: model.id, name, description },
                ],
              });
            }
            setOpenModel(null);
          }}
          others={draft.models.filter((existing) => existing.id !== model?.id)}
        />
      ) : null}
    </PageShell>
  );
}

/** One trail: what it describes, how sure the sorting was, and the model it is filed in. */
function TrailDialog({
  filed,
  modelName,
  models,
  onClose,
  onMove,
  trail,
}: {
  filed: string;
  modelName: (id: string) => string;
  models: Required<SubsystemModel>[];
  onClose: () => void;
  onMove: (to: string) => void;
  trail: GroupedTrail;
}) {
  const [to, setTo] = useState(filed);
  return (
    <Dialog onOpenChange={(next) => (next ? undefined : onClose())} open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{trail.title}</DialogTitle>
          <DialogDescription>
            {`#${trail.pr} by ${trail.author}. ${KINDS[trail.kind].label}, merged ${day.format(new Date(trail.mergedAt))}.`}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="mt-4 overflow-y-auto">
          <p className="text-pretty leading-relaxed">{trail.description}</p>
          <List title="Flows">
            {trail.flows.map((flow) => (
              <li key={flow}>{flow}</li>
            ))}
          </List>
          {trail.functions.length > 0 ? (
            <List title="Functions">
              {trail.functions.map((name) => (
                <li className="font-mono text-xs" key={name}>
                  {name}
                </li>
              ))}
            </List>
          ) : null}
          <Field>
            <FieldLabel>Subsystem model</FieldLabel>
            <Select onValueChange={(value) => setTo(String(value))} value={to}>
              <SelectTrigger aria-label="Subsystem model" className="w-full">
                <SelectValue>{modelName(to)}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {models.map((model) => (
                    <SelectItem key={model.id} value={model.id}>
                      {model.name}
                    </SelectItem>
                  ))}
                  <SelectItem value={NONE}>{modelName(NONE)}</SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
            <FieldDescription>
              {`Principal AI chose ${modelName(trail.model)} and was ${percent(trail.confidence)} sure.`}
              {trail.runnerUp
                ? ` Its second choice was ${modelName(trail.runnerUp.model)} at ${percent(trail.runnerUp.probability)}.`
                : ""}
            </FieldDescription>
          </Field>
          <a
            className="flex w-fit items-center gap-1 text-muted-foreground text-sm underline-offset-4 hover:underline"
            href={trail.url}
            rel="noreferrer"
            target="_blank"
          >
            Open the pull request
            <IconExternalLink className="size-4" />
          </a>
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button onClick={onClose} size="sm" type="button" variant="outline">
            Cancel
          </Button>
          <Button
            disabled={to === filed}
            onClick={() => onMove(to)}
            size="sm"
            type="button"
          >
            Move trail
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function List({
  children,
  title,
}: {
  children: React.ReactNode;
  title: string;
}) {
  return (
    <div className="flex flex-col gap-1">
      <h3 className="font-medium text-sm">{title}</h3>
      <ul className="flex list-disc flex-col gap-1 pl-5 text-muted-foreground">
        {children}
      </ul>
    </div>
  );
}

/** Rename a model, rewrite what it covers, or fold it into another. Without `model`, add one. */
function ModelDialog({
  model,
  onClose,
  onSave,
  others,
}: {
  model?: Required<SubsystemModel>;
  onClose: () => void;
  onSave: (next: {
    name: string;
    description: string;
    mergeInto: string | null;
  }) => void;
  others: Required<SubsystemModel>[];
}) {
  const [name, setName] = useState(model?.name ?? "");
  const [description, setDescription] = useState(model?.description ?? "");
  const [mergeInto, setMergeInto] = useState(ALL);
  const merging = mergeInto !== ALL;
  const unchanged =
    !merging &&
    name.trim() === (model?.name ?? "") &&
    description.trim() === (model?.description ?? "");
  return (
    <Dialog onOpenChange={(next) => (next ? undefined : onClose())} open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{model ? "Edit model" : "New model"}</DialogTitle>
          <DialogDescription>
            {model
              ? "The description is what Principal AI reads when it sorts a trail."
              : "Describe the behaviour this model covers. Principal AI reads the description when it sorts a trail."}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="mt-4 overflow-y-auto">
          <Field>
            <FieldLabel htmlFor="model-name">Name</FieldLabel>
            <Input
              disabled={merging}
              id="model-name"
              onChange={(event) => setName(event.target.value)}
              value={name}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="model-description">Description</FieldLabel>
            <Textarea
              disabled={merging}
              id="model-description"
              onChange={(event) => setDescription(event.target.value)}
              rows={3}
              value={description}
            />
          </Field>
          {model && others.length > 0 ? (
            <Field>
              <FieldLabel>Merge into</FieldLabel>
              <Select
                onValueChange={(value) => setMergeInto(String(value))}
                value={mergeInto}
              >
                <SelectTrigger aria-label="Merge into" className="w-full">
                  <SelectValue>
                    {merging
                      ? others.find((other) => other.id === mergeInto)?.name
                      : "Keep it separate"}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value={ALL}>Keep it separate</SelectItem>
                    {others.map((other) => (
                      <SelectItem key={other.id} value={other.id}>
                        {other.name}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
              <FieldDescription>
                Merging moves every trail to the other model and removes this
                one.
              </FieldDescription>
            </Field>
          ) : null}
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button onClick={onClose} size="sm" type="button" variant="outline">
            Cancel
          </Button>
          <Button
            disabled={unchanged || (!merging && name.trim() === "")}
            onClick={() =>
              onSave({
                name: name.trim(),
                description: description.trim(),
                mergeInto: merging ? mergeInto : null,
              })
            }
            size="sm"
            type="button"
          >
            {merging ? "Merge" : model ? "Save" : "Add model"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
