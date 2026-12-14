import { getFileConfig } from "@principal-ai/file-city-builder";
import {
  IconBrandGolang,
  IconBrandNpm,
  IconBrandPython,
  IconBrandRust,
  IconCheck,
  IconCopy,
  IconExternalLink,
  IconFileSearch,
  IconGitPullRequest,
  IconPackage,
  IconRepeat,
  IconRoute,
  IconTestPipe,
} from "@tabler/icons-react";
import { AnimatePresence, motion } from "motion/react";
import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { GroupedTrail, RepoGrouping } from "./grouping";
import {
  CITY_SURFACE,
  isDark,
  LAYER_COLORS,
  type MapLayer,
  mix,
  OTHER,
  TEST_FILE,
  TEST_KINDS,
} from "./map-colors";

const loadCity = () => import("./spec-city");
const SpecCity = lazy(loadCity);

/*
 * The screen where a person watches a spec being made from their repository.
 *
 * A sketch of the experience, played from trails that already exist. Nothing here talks to a
 * server: `position` walks through the trails in the order they were merged, and everything on the
 * screen is worked out from it. The real thing would move `position` as trails are published.
 *
 * The spec is the subsystem models as headings, and under each the titles of its trails, which
 * already read as statements of what the code does.
 *
 * While it runs the screen shows one thing: the city, and the one change being followed. The spec
 * itself is shown when it is finished, and not while it grows, because watching two things move at
 * once was hard to follow.
 */

/** Before anything: the person has not given a repository yet. */
export const START = -2;
/** The repository is being read and its city is rising. No trail yet. */
export const READING = -1;

const NONE = "none-of-these";
const NOW = { light: "#18181b", dark: "#fafafa" };
const BLEND_MS = 1800;
const FADE_MS = 2200;
/** How long the city takes to rise, as `spec-city` grows it, and a breath more. */
const RISE_MS = 2700;
/** One kind of test is lit where it stands, then sinks. */
const LIT_MS = 1700;
const DOWN_MS = 1500;
const PICK_MS = 3200;
/** The largest packages are pointed out one at a time. Past this many, the rest are shown together. */
const PACKAGES_NAMED = 3;
/** The least time anything stays on the card at the top. */
const CAPTION_MS = 3200;
const WORKSPACES = ["packages", "apps", "crates", "libs", "sdks"];

/**
 * A number that runs from 0 to 1 over `ms` each time `key` changes, and is 0 while there is no key.
 * It moves in steps, because every step redraws the city.
 */
function useRamp(key: string | undefined, ms: number) {
  const [at, setAt] = useState(0);
  useLayoutEffect(() => {
    setAt(0);
    if (!key) return;
    const began = performance.now();
    let frame = requestAnimationFrame(function tick(now) {
      const next = Math.min((now - began) / ms, 1);
      setAt(Math.round(next * 16) / 16);
      if (next < 1) frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [key, ms]);
  return at;
}

/** What the card at the top says. Two captions with the same `key` are the same caption. */
type Caption = {
  key: string;
  /** Which picture stands beside it. The picture stays while captions of one step come and go. */
  step: keyof typeof STEP_ICONS;
  /** A package's kind, when the caption is about one: its logo stands in for the step's picture. */
  logo?: string;
  kicker: string;
  color?: string;
  title: string;
};

/*
 * The kinds of package, each with the logo people know it by. A stand-in: a package's kind is
 * guessed from the ending most of its files have. The real thing would read `packageManager` from
 * `PackageLayerModule.discoverPackages`, which knows it from the manifest.
 */
const PACKAGE_KINDS = [
  {
    id: "npm",
    label: "npm",
    icon: IconBrandNpm,
    match: /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/,
  },
  { id: "cargo", label: "Cargo", icon: IconBrandRust, match: /\.rs$/ },
  { id: "python", label: "Python", icon: IconBrandPython, match: /\.py$/ },
  { id: "go", label: "Go", icon: IconBrandGolang, match: /\.go$/ },
];

function packageKind(paths: string[]) {
  const ranked = PACKAGE_KINDS.map((kind) => ({
    kind,
    n: paths.filter((path) => kind.match.test(path)).length,
  })).sort((a, b) => b.n - a.n);
  return ranked[0].n > 0 ? ranked[0].kind : null;
}

const STEP_ICONS = {
  reading: IconFileSearch,
  packages: IconPackage,
  sorting: IconTestPipe,
  picking: IconGitPullRequest,
  following: IconRoute,
};

/**
 * The caption to show: the newest one, but never before the one on screen has had `ms` to be read.
 * When several come and go inside that time, the ones in between are skipped.
 */
function useHeld(next: Caption, ms: number) {
  const [held, setHeld] = useState(next);
  const since = useRef(performance.now());
  const newest = useRef(next);
  newest.current = next;
  const nextKey = next.key;
  const heldKey = held.key;
  useEffect(() => {
    if (nextKey === heldKey) return;
    const wait = Math.max(0, ms - (performance.now() - since.current));
    const timer = setTimeout(() => {
      since.current = performance.now();
      setHeld(newest.current);
    }, wait);
    return () => clearTimeout(timer);
  }, [nextKey, heldKey, ms]);
  return held;
}

/** Where the city is framed: clear of the card while it runs, clear of the spec when it is done. */
const CARD_AREA = { top: 0.14 };
const RAIL_AREA = { left: 0.04, right: 0.36 };

type Section = {
  id: string;
  name: string;
  description: string;
  color: string;
  trails: GroupedTrail[];
};

function count(n: number, one: string, many = `${one}s`) {
  return `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
}

function toMarkdown(repo: string, sections: Section[]) {
  const parts = sections.map(
    (section) =>
      `## ${section.name}\n\n${section.description}\n\n${section.trails
        .map((trail) => `- ${trail.title} ([#${trail.pr}](${trail.url}))`)
        .join("\n")}`,
  );
  return `# ${repo}\n\n${parts.join("\n\n")}\n`;
}

export function SpecBuild({
  repo,
  files,
  startAt = START,
  playing = true,
  trailMs = 4400,
  readingMs = 2800,
}: {
  repo: RepoGrouping;
  /** Every file in the repository: its path and its size in bytes. Without it there is no city. */
  files?: Record<string, number>;
  /** `START`, `READING`, the number of the trail being followed, or the trail count for finished. */
  startAt?: number;
  /** Whether the screen moves on by itself. A story that shows one moment turns it off. */
  playing?: boolean;
  trailMs?: number;
  /** How long the risen city and the card are shown before the first package is pointed out. */
  readingMs?: number;
}) {
  const trails = useMemo(
    () =>
      [...repo.trails].sort(
        (a, b) => Date.parse(a.mergedAt) - Date.parse(b.mergedAt),
      ),
    [repo],
  );
  const total = trails.length;
  const [position, setPosition] = useState(Math.min(startAt, total));
  const [address, setAddress] = useState(`github.com/${repo.repo}`);
  /** In the finished spec, the line the person is pointing at: its trail is drawn in the city. */
  const [picked, setPicked] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [grown, setGrown] = useState(false);
  /*
   * The city's code is fetched while the person is still on the first screen, and the city is
   * shown only once it has drawn a frame. Otherwise the screen flashes: a loading block, then an
   * empty canvas, then the city.
   */
  const [cityReady, setCityReady] = useState(false);
  useEffect(() => void loadCity(), []);
  const mode = isDark() ? "dark" : "light";

  useEffect(() => {
    if (!playing || position < 0 || position >= total) return;
    const timer = setTimeout(() => setPosition((at) => at + 1), trailMs);
    return () => clearTimeout(timer);
  }, [playing, position, total, trailMs]);

  /* The test files by kind, largest first: each kind is set aside as one batch. */
  const testKinds = useMemo(() => {
    const byKind = new Map<string, string[]>();
    for (const path of Object.keys(files ?? {})) {
      if (!TEST_FILE.test(path)) continue;
      const kind = TEST_KINDS.find((item) => item.match.test(path));
      if (kind) byKind.set(kind.id, [...(byKind.get(kind.id) ?? []), path]);
    }
    return TEST_KINDS.flatMap((kind) => {
      const paths = byKind.get(kind.id);
      return paths ? [{ ...kind, files: paths }] : [];
    }).sort((a, b) => b.files.length - a.files.length);
  }, [files]);

  /*
   * What happens before the first change, as a script of moments: the files are read and the city
   * rises, each kind of test is lit where it stands and then sinks, and the merged pull requests
   * to follow are chosen. `moment` walks through it.
   */
  /*
   * The packages, largest first. A stand-in: the fixture lists code files and no manifests, so a
   * package here is a folder under `packages`, `apps`, `crates`, `libs` or `sdks`, or a top folder.
   * The real thing would ask `PackageLayerModule.discoverPackages` in
   * `@principal-ai/codebase-composition`, which reads the manifests.
   */
  const packages = useMemo(() => {
    const byPackage = new Map<string, string[]>();
    for (const path of Object.keys(files ?? {})) {
      const parts = path.split("/");
      const nested = WORKSPACES.includes(parts[0]) && parts.length > 2;
      const key = nested ? `${parts[0]}/${parts[1]}` : parts[0];
      byPackage.set(key, [...(byPackage.get(key) ?? []), path]);
    }
    return [...byPackage.entries()]
      .map(([path, inside]) => ({
        path,
        name: path.split("/").at(-1) ?? path,
        kind: packageKind(inside),
        files: inside,
      }))
      .sort((a, b) => b.files.length - a.files.length);
  }, [files]);

  /*
   * The packages as they are pointed out: the largest few one at a time, then the rest together.
   * Each one stays as long as its caption does, so the city and the card at the top keep step.
   */
  const packageSteps = useMemo(() => {
    const alone = packages.length <= PACKAGES_NAMED + 1;
    const named = alone ? packages : packages.slice(0, PACKAGES_NAMED);
    const rest = alone ? [] : packages.slice(PACKAGES_NAMED);
    const restKinds = new Set(rest.map((item) => item.kind));
    // The rest get a logo only when they are all one kind.
    const restKind = restKinds.size === 1 ? rest[0].kind : null;
    const filesIn = rest.reduce((sum, item) => sum + item.files.length, 0);
    return [
      ...named.map((item, index) => ({
        through: index + 1,
        files: item.files,
        logo: item.kind?.id,
        title: `Found the ${item.name} ${item.kind ? `${item.kind.label} ` : ""}package, ${count(item.files.length, "file")}`,
      })),
      ...(rest.length > 0
        ? [
            {
              through: packages.length,
              files: rest.flatMap((item) => item.files),
              logo: restKind?.id,
              title: `Found ${rest.length} more ${restKind ? `${restKind.label} ` : ""}packages, ${count(filesIn, "file")}`,
            },
          ]
        : []),
    ];
  }, [packages]);

  const script = useMemo(
    () => [
      { stage: "reading" as const, kind: -1, lit: false, ms: readingMs },
      ...packageSteps.map((_, kind) => ({
        stage: "packages" as const,
        kind,
        lit: true,
        ms: CAPTION_MS,
      })),
      ...testKinds.flatMap((_, kind) => [
        { stage: "sorting" as const, kind, lit: true, ms: LIT_MS },
        { stage: "sorting" as const, kind, lit: false, ms: DOWN_MS },
      ]),
      { stage: "picking" as const, kind: -1, lit: false, ms: PICK_MS },
    ],
    [packageSteps, testKinds, readingMs],
  );
  const [moment, setMoment] = useState(0);
  const reading = position === READING;
  const now = script[reading ? moment : 0];
  const stage = now.stage;
  const picking = stage === "picking";
  /** The packages found so far, and the one being pointed out now. */
  const found =
    stage === "reading" && position < 0
      ? []
      : stage === "packages"
        ? packages.slice(0, packageSteps[now.kind].through)
        : packages;
  const litPackage = stage === "packages" ? packageSteps[now.kind] : null;
  const litKind = stage === "sorting" && now.lit ? testKinds[now.kind] : null;
  const flatFiles = useMemo(() => {
    const through =
      position >= 0 || picking
        ? testKinds.length
        : stage === "sorting"
          ? now.kind + (now.lit ? 0 : 1)
          : 0;
    return testKinds.slice(0, through).flatMap((kind) => kind.files);
  }, [testKinds, position, picking, stage, now]);

  // The city is drawn flat first and rises a moment later, so the person sees it being built.
  const started = position >= READING;
  useEffect(() => {
    if (!started) return setGrown(false);
    const timer = setTimeout(() => setGrown(true), 700);
    return () => clearTimeout(timer);
  }, [started]);

  /* The card about the repository waits until the city has finished rising, so the rise has the screen to itself. */
  const rising = grown && cityReady;
  const [risen, setRisen] = useState(false);
  useEffect(() => {
    if (!rising) return setRisen(false);
    const timer = setTimeout(() => setRisen(true), RISE_MS);
    return () => clearTimeout(timer);
  }, [rising]);

  /* The script moves on by itself. Its first moment is timed from when the city has risen, however long that took. */
  useEffect(() => {
    if (!reading) return setMoment(0);
    if (!playing || (moment === 0 && !risen)) return;
    const timer = setTimeout(() => {
      if (moment + 1 < script.length) setMoment(moment + 1);
      else setPosition(0);
    }, script[moment].ms);
    return () => clearTimeout(timer);
  }, [reading, playing, moment, script, risen]);

  /*
   * A subsystem keeps one colour for the whole run, so it is chosen from every trail and not from
   * the ones that have landed: the eight that touch the most files get a hue, the rest share one.
   */
  const colorOf = useMemo(() => {
    const touched = new Map<string, Set<string>>();
    for (const trail of trails) {
      const set = touched.get(trail.model) ?? new Set();
      for (const file of trail.files) set.add(file);
      touched.set(trail.model, set);
    }
    const ranked = [...touched.entries()]
      .filter(([id]) => id !== NONE)
      .sort((a, b) => b[1].size - a[1].size)
      .slice(0, LAYER_COLORS.light.length)
      .map(([id]) => id);
    return (id: string) => {
      const slot = ranked.indexOf(id);
      return slot === -1 ? OTHER[mode] : LAYER_COLORS[mode][slot];
    };
  }, [trails, mode]);

  const current = position >= 0 && position < total ? trails[position] : null;
  const done = position >= total;

  const sections = useMemo<Section[]>(() => {
    const landed = trails.slice(0, Math.max(0, Math.min(position + 1, total)));
    const byModel = new Map<string, Section>();
    for (const trail of landed) {
      const model = repo.models.find((item) => item.id === trail.model);
      const section = byModel.get(trail.model) ?? {
        id: trail.model,
        name: model?.name ?? model?.id ?? "No subsystem yet",
        description:
          model?.description ?? "These trails fit none of the subsystems.",
        color: colorOf(trail.model),
        trails: [],
      };
      section.trails.push(trail);
      byModel.set(trail.model, section);
    }
    return [...byModel.values()];
  }, [trails, position, total, repo.models, colorOf]);

  /*
   * The files of the change being followed take their subsystem's colour gradually. `blend` runs
   * from 0 to 1 over the first part of each change, in steps, because every step redraws the city.
   */
  const currentId = current?.id;
  const blend = useRamp(currentId, BLEND_MS);

  /*
   * While the repository is read the city wears its own colours, one per kind of file. They fade to
   * plain when the first package is pointed out, so the colours after that mean one thing at a time.
   */
  const fade = useRamp(
    reading && stage !== "reading" ? "fade" : undefined,
    FADE_MS,
  );
  const ownColor = !reading ? 0 : stage === "reading" ? 1 : 1 - fade;

  const layers = useMemo<MapLayer[]>(() => {
    const settled = sections.map((section) => ({
      id: section.id,
      name: section.name,
      color: section.color,
      files: [
        ...new Set(
          section.trails
            .filter((trail) => trail.id !== current?.id)
            .flatMap((trail) => trail.files),
        ),
      ],
    }));
    if (litPackage)
      return [
        {
          id: "package",
          name: "Packages",
          color: LAYER_COLORS[mode][0],
          files: litPackage.files,
        },
      ];
    if (litKind)
      return [
        {
          id: "lit",
          name: litKind.label,
          color: LAYER_COLORS[mode][3],
          files: litKind.files,
        },
      ];
    if (!current) return settled;
    const already = new Set(settled.flatMap((layer) => layer.files));
    return [
      ...settled,
      {
        id: "arriving",
        name: "Arriving",
        color: mix(
          CITY_SURFACE[mode].building,
          colorOf(current.model),
          blend * blend * (3 - 2 * blend),
        ),
        files: current.files.filter((file) => !already.has(file)),
      },
    ];
  }, [sections, current, mode, colorOf, blend, litKind, litPackage]);

  const currentSection = sections.find((s) => s.id === current?.model);
  const caption = useHeld(
    current
      ? {
          key: current.id,
          step: "following",
          kicker: currentSection?.name ?? "",
          color: currentSection?.color,
          title: current.title,
        }
      : {
          key: `${stage}-${now.kind}`,
          step: stage,
          logo: stage === "packages" ? packageSteps[now.kind].logo : undefined,
          kicker:
            stage === "picking"
              ? "Pick changes"
              : stage === "sorting"
                ? "Set aside tests"
                : stage === "packages"
                  ? "Find packages"
                  : "Read the files",
          title:
            stage === "picking"
              ? "Picking the changes worth following"
              : stage === "sorting"
                ? `Setting aside ${count(testKinds[now.kind].files.length, "file")}: ${testKinds[now.kind].label}`
                : stage === "packages"
                  ? packageSteps[now.kind].title
                  : "Reading the repository",
        },
    CAPTION_MS,
  );

  /* Only one trail is ever drawn over the city: the one being followed, or the one pointed at. */
  const cityTrails = useMemo(() => {
    const id = current?.id ?? picked;
    const trail = id ? trails.find((item) => item.id === id) : undefined;
    return trail
      ? [{ id: trail.id, color: NOW[mode], files: trail.files }]
      : [];
  }, [trails, current, picked, mode]);

  const covered = useMemo(() => {
    const set = new Set<string>();
    for (const section of sections)
      for (const trail of section.trails)
        for (const file of trail.files)
          if (!files || file in files) set.add(file);
    return set.size;
  }, [sections, files]);
  const fileCount = files ? Object.keys(files).length : 0;
  /** The files a trail could pass through: everything that is not a test. */
  const sourceCount = useMemo(
    () =>
      files
        ? Object.keys(files).filter((path) => !TEST_FILE.test(path)).length
        : 0,
    [files],
  );
  /*
   * The kinds of file by share, largest first, named and coloured as File City does it. The city
   * and this row ask the same function, so the row is the key to the city's colours. Kinds with
   * one name are one kind here, in the colour most of them have, and a kind under one in a hundred
   * is left out.
   */
  const languages = useMemo(() => {
    const paths = Object.keys(files ?? {});
    const byName = new Map<
      string,
      { colors: Map<string, number>; n: number }
    >();
    for (const path of paths) {
      const config = getFileConfig(path);
      const name =
        config.category === "Testing"
          ? "Tests"
          : // File City names some files by their role, such as "Index (TS)": here they are their language.
            /^TSX$|\(TSX?\)$/.test(config.displayName ?? "")
            ? "TypeScript"
            : /^JSX$|\(JSX?\)$/.test(config.displayName ?? "")
              ? "JavaScript"
              : (config.displayName ?? "Other");
      const kind = byName.get(name) ?? { colors: new Map(), n: 0 };
      kind.colors.set(config.color, (kind.colors.get(config.color) ?? 0) + 1);
      kind.n += 1;
      byName.set(name, kind);
    }
    return [...byName.entries()]
      .map(([name, kind]) => ({
        name,
        color: [...kind.colors.entries()].sort((a, b) => b[1] - a[1])[0][0],
        share: kind.n / Math.max(paths.length, 1),
      }))
      .filter((kind) => kind.share >= 0.01)
      .sort((a, b) => b.share - a.share);
  }, [files]);

  /*
   * The card about the repository. Every row is there from the start and gets its value when the
   * stage that finds it has run. A row with nothing to say for this repository is left out.
   */
  const manifestsRead = found.length > 0 && found.length === packages.length;
  const facts: { label: string; value: string | null; bar?: boolean }[] = [
    {
      label: "Files",
      value:
        risen && languages.length > 0
          ? languages
              .map((item) => `${item.name} ${Math.round(item.share * 100)}%`)
              .join(", ")
          : null,
      bar: true,
    },
    {
      label: "Shape",
      value:
        // A conclusion, so it waits for the last package: a count that climbs reads as a wrong answer.
        !manifestsRead
          ? null
          : packages.length === 1
            ? "One package"
            : `Monorepo, ${count(packages.length, "package")}`,
    },
    {
      label: "Size",
      value:
        // A conclusion, like the shape: it waits until every kind of test has been set aside.
        position >= 0 || picking
          ? `${count(fileCount - flatFiles.length, "source file")}, ${count(flatFiles.length, "test file")} set aside`
          : null,
    },
  ];

  const landedCount = sections.reduce(
    (sum, item) => sum + item.trails.length,
    0,
  );

  const StepIcon =
    PACKAGE_KINDS.find((kind) => kind.id === caption.logo)?.icon ??
    STEP_ICONS[caption.step];

  if (position === START)
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6">
        <form
          className="flex w-full max-w-lg flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            setPosition(READING);
          }}
        >
          <div className="flex flex-col gap-2">
            <h1 className="font-semibold text-2xl">
              Get a spec of what your code does
            </h1>
            <p className="text-muted-foreground">
              Give a public GitHub repository. OpenBot follows its recent
              changes through the code and writes down what each part does. You
              can watch it happen.
            </p>
          </div>
          <div className="flex gap-2">
            <Input
              aria-label="Repository address"
              onChange={(event) => setAddress(event.target.value)}
              placeholder="github.com/owner/repository"
              value={address}
            />
            <Button disabled={!address.trim()} type="submit">
              Build the spec
            </Button>
          </div>
        </form>
      </div>
    );

  return (
    <div className="relative flex min-h-0 flex-1 overflow-hidden">
      <div className="relative min-w-0 flex-1">
        {files ? (
          <div
            className={cn(
              "size-full transition-opacity duration-1000",
              cityReady ? "opacity-100" : "opacity-0",
            )}
          >
            <Suspense fallback={null}>
              <SpecCity
                files={files}
                grown={grown && cityReady}
                layers={layers}
                flatFiles={flatFiles}
                ownColor={ownColor}
                onReady={() => setCityReady(true)}
                safeArea={done ? RAIL_AREA : CARD_AREA}
                trails={cityTrails}
              />
            </Suspense>
          </div>
        ) : null}
        {/*
         * The city is only for watching: the camera is ours. The 3D canvas turns pointer events back
         * on for itself, so a class on its wrapper does not stop it. This sheet lies over the city
         * and takes every drag, scroll and touch before the canvas can.
         */}
        <div
          aria-hidden
          className="absolute inset-0 touch-none"
          onWheel={(event) => event.stopPropagation()}
        />

        <AnimatePresence>
          {done ? null : (
            <motion.div
              animate={{ opacity: 1 }}
              className="pointer-events-none absolute inset-0"
              exit={{ opacity: 0 }}
              initial={{ opacity: 0 }}
              key="watching"
              transition={{ duration: 0.5 }}
            >
              <div className="absolute top-4 left-4 flex w-96 flex-col gap-3">
                <div
                  className={cn(
                    "flex flex-col gap-3 rounded-xl border border-border bg-background/95 p-4 shadow-sm transition-opacity duration-1000",
                    risen ? "opacity-100" : "opacity-0",
                  )}
                >
                  <div className="flex items-center gap-2.5">
                    {/* The owner's picture, as GitHub serves it for any account or organization. */}
                    <img
                      alt=""
                      className="size-8 shrink-0 rounded-md border border-border bg-muted"
                      height={32}
                      src={`https://github.com/${repo.repo.split("/")[0]}.png?size=64`}
                      width={32}
                    />
                    <p className="truncate font-medium text-base">
                      {repo.repo}
                    </p>
                  </div>
                  <dl className="flex flex-col gap-2.5">
                    {facts.map((fact) => (
                      <div
                        className="grid grid-cols-[6.5rem_1fr] gap-x-2 text-sm"
                        key={fact.label}
                      >
                        <dt className="text-muted-foreground">{fact.label}</dt>
                        <dd className="min-h-5">
                          <AnimatePresence initial={false} mode="wait">
                            {fact.value ? (
                              <motion.div
                                animate={{ opacity: 1 }}
                                className="flex flex-col gap-1.5 tabular-nums"
                                exit={{ opacity: 0 }}
                                initial={{ opacity: 0 }}
                                key={fact.value}
                                transition={{ duration: 0.7 }}
                              >
                                {fact.bar ? (
                                  <span
                                    aria-hidden
                                    className="mt-1.5 flex h-1.5 gap-px overflow-hidden rounded-full"
                                  >
                                    {languages.map((item) => (
                                      <span
                                        key={item.name}
                                        style={{
                                          background: item.color,
                                          flexGrow: item.share,
                                        }}
                                      />
                                    ))}
                                  </span>
                                ) : null}
                                {fact.bar ? (
                                  <span className="flex flex-wrap gap-x-3 gap-y-1">
                                    {languages.map((item) => (
                                      <span
                                        className="flex items-center gap-1.5"
                                        key={item.name}
                                      >
                                        <span
                                          aria-hidden
                                          className="size-2.5 shrink-0 rounded-full"
                                          style={{ background: item.color }}
                                        />
                                        {`${item.name} ${Math.round(item.share * 100)}%`}
                                      </span>
                                    ))}
                                  </span>
                                ) : (
                                  fact.value
                                )}
                              </motion.div>
                            ) : null}
                          </AnimatePresence>
                        </dd>
                      </div>
                    ))}
                  </dl>
                </div>
              </div>
              {sections.length > 0 ? (
                <ul
                  aria-label="Subsystems found so far"
                  className="absolute top-4 right-4 flex max-h-[60%] w-64 flex-col overflow-hidden rounded-xl border border-border bg-background/95 p-2 shadow-sm"
                >
                  {sections.map((section) => (
                    <motion.li
                      animate={{ opacity: 1 }}
                      className={cn(
                        "flex items-center gap-2 rounded-md px-2 py-1.5 text-sm transition-colors duration-700",
                        section.id === current?.model && "bg-muted",
                      )}
                      initial={{ opacity: 0 }}
                      key={section.id}
                      transition={{ duration: 0.8 }}
                    >
                      <span
                        aria-hidden
                        className="size-2.5 shrink-0 rounded-full"
                        style={{ background: section.color }}
                      />
                      <span className="min-w-0 flex-1 truncate">
                        {section.name}
                      </span>
                      <motion.span
                        animate={{ opacity: 1 }}
                        aria-label={count(section.trails.length, "trail")}
                        className="font-medium tabular-nums"
                        initial={{ opacity: 0 }}
                        key={section.trails.length}
                        transition={{ duration: 0.6 }}
                      >
                        {section.trails.length}
                      </motion.span>
                    </motion.li>
                  ))}
                </ul>
              ) : null}
              <div className="pointer-events-none absolute inset-x-6 top-4 flex justify-center">
                <div className="flex w-full max-w-xl items-start gap-4 rounded-xl border border-border bg-background/95 p-5 shadow-sm">
                  <div className="flex size-12 shrink-0 items-center justify-center rounded-lg bg-muted">
                    <AnimatePresence initial={false} mode="wait">
                      <motion.span
                        animate={{ opacity: 1, scale: 1 }}
                        aria-hidden
                        exit={{ opacity: 0, scale: 0.85 }}
                        initial={{ opacity: 0, scale: 0.85 }}
                        key={`${caption.step}-${caption.logo}`}
                        transition={{ duration: 0.6, ease: "easeInOut" }}
                      >
                        <StepIcon className="size-6" />
                      </motion.span>
                    </AnimatePresence>
                  </div>
                  <div
                    aria-live="polite"
                    className="flex min-h-20 min-w-0 flex-1 flex-col gap-1.5"
                  >
                    {/* The line above changes only when the step or the subsystem does. */}
                    <div className="min-h-5">
                      <AnimatePresence initial={false} mode="wait">
                        <motion.p
                          animate={{ opacity: 1 }}
                          className="flex items-center gap-2 text-muted-foreground text-sm"
                          exit={{ opacity: 0 }}
                          initial={{ opacity: 0 }}
                          key={`${caption.step}-${caption.kicker}`}
                          transition={{ duration: 0.6, ease: "easeInOut" }}
                        >
                          {caption.color ? (
                            <span
                              aria-hidden
                              className="size-2.5 shrink-0 rounded-full"
                              style={{ background: caption.color }}
                            />
                          ) : null}
                          {caption.kicker}
                        </motion.p>
                      </AnimatePresence>
                    </div>
                    <AnimatePresence initial={false} mode="wait">
                      <motion.p
                        animate={{ opacity: 1, y: 0 }}
                        className="font-medium text-xl"
                        exit={{ opacity: 0, y: -6 }}
                        initial={{ opacity: 0, y: 6 }}
                        key={caption.key}
                        transition={{ duration: 0.7, ease: "easeInOut" }}
                      >
                        {caption.title}
                      </motion.p>
                    </AnimatePresence>
                  </div>
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {done ? (
        <motion.aside
          animate={{ opacity: 1, x: 0 }}
          className="absolute inset-y-0 right-0 flex w-[30rem] flex-col border-border border-l bg-background"
          initial={{ opacity: 0, x: 48 }}
          transition={{ duration: 0.7, ease: [0.22, 1, 0.36, 1] }}
        >
          <header className="flex flex-col gap-3 border-border border-b p-4">
            <div>
              <h1 className="truncate font-semibold text-lg">{repo.repo}</h1>
              <p className="text-muted-foreground text-sm">
                {`${count(landedCount, "behavior")} in ${count(sections.length, "subsystem")}.`}
              </p>
            </div>
            <div className="flex gap-2">
              <Button
                onClick={() => {
                  void navigator.clipboard?.writeText(
                    toMarkdown(repo.repo, sections),
                  );
                  setCopied(true);
                  setTimeout(() => setCopied(false), 2000);
                }}
              >
                {copied ? (
                  <IconCheck data-icon="inline-start" />
                ) : (
                  <IconCopy data-icon="inline-start" />
                )}
                {copied ? "Copied" : "Copy spec"}
              </Button>
              <Button
                onClick={() => {
                  setPicked(null);
                  setPosition(READING);
                }}
                variant="outline"
              >
                <IconRepeat data-icon="inline-start" />
                Watch again
              </Button>
            </div>
          </header>

          <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-4">
            {sections.map((section) => (
              <section className="flex flex-col gap-2" key={section.id}>
                <div className="flex items-baseline gap-2">
                  <span
                    aria-hidden
                    className="size-2.5 shrink-0 rounded-full"
                    style={{ background: section.color }}
                  />
                  <h2 className="font-medium text-base">{section.name}</h2>
                </div>
                <ul className="flex flex-col">
                  {section.trails.map((trail) => (
                    <li
                      className={cn(
                        "-mx-2 rounded-md px-2 py-1.5 text-sm",
                        picked === trail.id && "bg-muted",
                      )}
                      key={trail.id}
                      onMouseEnter={() => setPicked(trail.id)}
                      onMouseLeave={() => setPicked(null)}
                    >
                      {trail.title}{" "}
                      <a
                        className="inline-flex items-center gap-0.5 whitespace-nowrap text-muted-foreground hover:text-foreground"
                        href={trail.url}
                        onBlur={() => setPicked(null)}
                        onFocus={() => setPicked(trail.id)}
                        rel="noreferrer"
                        target="_blank"
                      >
                        #{trail.pr}
                        <IconExternalLink aria-hidden className="size-3.5" />
                      </a>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
            <p className="text-muted-foreground text-sm">
              {`Point at a line to see where it runs in the city. Trails pass through ${covered.toLocaleString("en-US")} of ${count(sourceCount, "source file")}. The ${count(fileCount - sourceCount, "test file")} lie flat and are not counted.`}
            </p>
          </div>
        </motion.aside>
      ) : null}
    </div>
  );
}
