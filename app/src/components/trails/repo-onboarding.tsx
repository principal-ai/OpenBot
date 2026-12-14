import {
  IconBook,
  IconFileText,
  IconFolders,
  IconMap2,
  IconPencil,
  IconRoute,
  IconSearch,
  IconShieldCheck,
  IconShieldX,
} from "@tabler/icons-react";
import { AnimatePresence, motion } from "motion/react";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { cn } from "@/lib/utils";
import {
  CITY_SURFACE,
  isDark,
  LAYER_COLORS,
  type MapLayer,
  mix,
  TEST_FILE,
} from "./map-colors";

const loadCity = () => import("./spec-city");
const SpecCity = lazy(loadCity);

/*
 * The screen a person watches when their repository is first added.
 *
 * A sketch, played from two recordings of real runs on one repository. Nothing here talks to a
 * server.
 *
 * It has two parts, because knowing the scope and proving the detail cost very different amounts:
 *
 * 1. The outline. A quick run names every area of the repository, from its manifests, READMEs and
 *    folders. It covers every source file and proves nothing, so an area is drawn pale.
 * 2. The first trails. A second run follows a few flows through the code and checks each one line
 *    by line. An area with a trail is explored: it is drawn in full colour and counts its trails.
 *
 * It ends by saying how much is outlined and how much is explored, and that asking about any part
 * gets it explored. The rest is not missing, it is waiting.
 */

export type OnboardingStep = {
  kind: "search" | "read" | "look" | "write" | "check";
  title: string;
  detail: string;
  /** For a check: whether every function and line was found. */
  ok?: boolean;
  files: string[];
};

export type OnboardingRun = {
  repo: string;
  /** Every source file at the commit the runs read: its path and size in bytes. */
  files: Record<string, number>;
  outline: {
    seconds: number;
    /** What the Bot read before it named the areas. */
    steps: OnboardingStep[];
    areas: {
      id: string;
      name: string;
      description: string;
      folders: string[];
    }[];
  };
  trails: {
    seconds: number;
    items: {
      id: string;
      /** What the trail says happens. */
      title: string;
      components: { symbol: string; file: string }[];
      steps: OnboardingStep[];
    }[];
  };
};

const ICONS = {
  search: IconSearch,
  read: IconFileText,
  look: IconFolders,
  write: IconPencil,
  check: IconShieldCheck,
  failed: IconShieldX,
  proven: IconRoute,
  area: IconMap2,
  start: IconBook,
};

const NOW = { light: "#18181b", dark: "#fafafa" };
const CARD_AREA = { top: 0.14 };
/** How long the flat city takes to appear, and a breath more. */
const RISE_MS = 1600;
/** The least time a line stays on the card at the top. */
const CAPTION_MS = 2800;
/** How long the city shows one search or one read. Writing, checking and a proven trail get longer. */
const STEP_MS = 1400;
const SLOW_MS = 3000;
const AREA_MS = 2800;
const PROVEN_MS = 4200;
/** How strongly an area's colour shows: outlined, being named, and explored. */
const PALE = 0.2;
const NAMED = 0.6;
const EXPLORED = 0.48;

type Moment = {
  /** A step of the outline run, before any area is named. */
  step?: OnboardingStep;
  /** An area being named. */
  area?: number;
  /** A trail being researched, and whether it has just passed its check. */
  trail?: number;
  proven?: boolean;
  ms: number;
};

type Caption = {
  key: string;
  icon: keyof typeof ICONS;
  title: string;
  detail: string;
};

/** The newest caption, but never before the one on screen has had `ms` to be read. */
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

function count(n: number, one: string, many = `${one}s`) {
  return `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
}

export function RepoOnboarding({
  run,
  startAt = 0,
  playing = true,
}: {
  run: OnboardingRun;
  /** The moment to start on. A large number is the finished screen. */
  startAt?: number;
  playing?: boolean;
}) {
  const files = run.files;
  const areas = run.outline.areas;
  const trails = run.trails.items;
  const mode = isDark() ? "dark" : "light";

  const moments = useMemo<Moment[]>(
    () => [
      ...run.outline.steps.map((step) => ({ step, ms: SLOW_MS })),
      ...areas.map((_, area) => ({ area, ms: AREA_MS })),
      ...trails.flatMap((item, trail) => [
        ...item.steps.map((step) => ({
          trail,
          step,
          ms:
            step.kind === "write" || step.kind === "check" ? SLOW_MS : STEP_MS,
        })),
        { trail, proven: true, ms: PROVEN_MS },
      ]),
    ],
    [run, areas, trails],
  );
  const total = moments.length;

  const [moment, setMoment] = useState(Math.min(startAt, total));
  const [cityReady, setCityReady] = useState(false);
  const [grown, setGrown] = useState(false);
  const [risen, setRisen] = useState(false);
  useEffect(() => void loadCity(), []);
  useEffect(() => {
    const timer = setTimeout(() => setGrown(true), 700);
    return () => clearTimeout(timer);
  }, []);
  const rising = grown && cityReady;
  useEffect(() => {
    if (!rising) return;
    const timer = setTimeout(() => setRisen(true), RISE_MS);
    return () => clearTimeout(timer);
  }, [rising]);

  // The run waits for the city: its first moment is timed from when the city has risen.
  useEffect(() => {
    if (!playing || !risen || moment >= total) return;
    const timer = setTimeout(
      () => setMoment((at) => at + 1),
      moments[moment].ms,
    );
    return () => clearTimeout(timer);
  }, [playing, risen, moment, total, moments]);

  const done = moment >= total;
  const now = done ? null : moments[moment];
  const colorOf = useCallback(
    (area: number) => LAYER_COLORS[mode][area % LAYER_COLORS[mode].length],
    [mode],
  );

  const flatFiles = useMemo(
    () => Object.keys(files).filter((path) => TEST_FILE.test(path)),
    [files],
  );

  /* Which area each source file belongs to: the one whose folder holds it, the deepest winning. */
  const { ground, areaOf } = useMemo(() => {
    const owned = areas.map(() => [] as string[]);
    const of = new Map<string, number>();
    for (const path of Object.keys(files)) {
      let best = -1;
      let depth = 0;
      areas.forEach((item, area) => {
        for (const folder of item.folders)
          if (path.startsWith(`${folder}/`) && folder.length > depth) {
            best = area;
            depth = folder.length;
          }
      });
      if (best < 0) continue;
      of.set(path, best);
      if (!TEST_FILE.test(path)) owned[best].push(path);
    }
    return { ground: owned, areaOf: of };
  }, [areas, files]);

  /* A trail belongs to the area most of its functions live in. */
  const trailArea = useMemo(
    () =>
      trails.map((item) => {
        const votes = new Map<number, number>();
        for (const part of item.components) {
          const area = areaOf.get(part.file);
          if (area !== undefined) votes.set(area, (votes.get(area) ?? 0) + 1);
        }
        return [...votes.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? -1;
      }),
    [trails, areaOf],
  );
  const trailFiles = useCallback(
    (trail: number) =>
      [...new Set(trails[trail].components.map((item) => item.file))].filter(
        (file) => file in files,
      ),
    [trails, files],
  );

  /* How far the screen has got: the areas named, and the trails proven. */
  const named = useMemo(() => {
    if (done) return areas.length;
    const last = moments
      .slice(0, moment + 1)
      .reduce((most, item) => Math.max(most, (item.area ?? -1) + 1), 0);
    return now?.trail !== undefined ? areas.length : last;
  }, [moments, moment, done, now, areas]);
  const proven = useMemo(() => {
    const seen: number[] = [];
    moments.slice(0, moment + 1).forEach((item) => {
      if (item.proven && item.trail !== undefined) seen.push(item.trail);
    });
    return done ? trails.map((_, trail) => trail) : seen;
  }, [moments, moment, done, trails]);
  const trailsIn = (area: number) =>
    proven.filter((trail) => trailArea[trail] === area).length;

  /*
   * What is known so far, and so stands up in the city: the files the outline run has listed or
   * read, then every file of each area as it is named. Everything else lies flat.
   */
  const outlining = !done && now?.trail === undefined;
  const { seen, opened } = useMemo(() => {
    const seenSet = new Set<string>();
    const openedSet = new Set<string>();
    for (const item of moments.slice(0, moment + (risen ? 1 : 0))) {
      if (item.trail !== undefined || !item.step) continue;
      for (const file of item.step.files) {
        seenSet.add(file);
        if (item.step.kind === "read") openedSet.add(file);
      }
    }
    return { seen: seenSet, opened: [...openedSet] };
  }, [moments, moment, risen]);
  const sunkFiles = useMemo(
    () =>
      outlining
        ? Object.keys(files).filter(
            (path) => !seen.has(path) && (areaOf.get(path) ?? named) >= named,
          )
        : [],
    [outlining, files, seen, areaOf, named],
  );
  /* A test is drawn pale and flat once its area is known. Before that it is flat like the rest. */
  const knownTests = useMemo(
    () =>
      outlining
        ? flatFiles.filter((path) => (areaOf.get(path) ?? named) < named)
        : flatFiles,
    [outlining, flatFiles, areaOf, named],
  );

  /* What the Bot has read so far for the trail it is on. */
  const readSoFar = useMemo(() => {
    if (!now || now.trail === undefined || now.proven) return [];
    const first = moments.findIndex((item) => item.trail === now.trail);
    const set = new Set<string>();
    for (const item of moments.slice(first, moment))
      for (const file of item.step?.files ?? [])
        if (file in files) set.add(file);
    return [...set];
  }, [moments, moment, now, files]);

  const layers = useMemo<MapLayer[]>(() => {
    const plain = CITY_SURFACE[mode].building;
    const out: MapLayer[] = [];
    const working = now?.trail !== undefined ? trailArea[now.trail] : -1;
    if (now?.step && risen)
      out.push({
        id: "now",
        name: now.step.title,
        // Looking lights where it looked in amber. Reading lights the file in its area's colour,
        // or in blue before there are areas.
        color:
          now.step.kind === "search" || now.step.kind === "look"
            ? LAYER_COLORS[mode][3]
            : working < 0
              ? LAYER_COLORS[mode][0]
              : colorOf(working),
        files: now.step.files.filter((file) => file in files),
      });
    if (working >= 0 && !now?.proven)
      out.push({
        id: "reading",
        name: "Read so far",
        color: mix(plain, colorOf(working), 0.7),
        files: readSoFar,
      });
    for (const trail of proven)
      out.push({
        id: `trail-${trail}`,
        name: trails[trail].title,
        color: colorOf(trailArea[trail]),
        files: trailFiles(trail),
      });
    const explored = new Set(proven.map((trail) => trailArea[trail]));
    for (let area = 0; area < named; area += 1)
      out.push({
        id: `area-${area}`,
        name: areas[area].name,
        color: mix(
          plain,
          colorOf(area),
          now?.area === area ? NAMED : explored.has(area) ? EXPLORED : PALE,
        ),
        files: ground[area],
      });
    // Before its area is named, a file the outline run opened stays softly lit.
    if (outlining)
      out.push({
        id: "opened",
        name: "Read for the outline",
        color: mix(plain, LAYER_COLORS[mode][0], 0.5),
        files: opened,
      });
    return out;
  }, [
    mode,
    now,
    risen,
    readSoFar,
    proven,
    named,
    ground,
    files,
    areas,
    trails,
    trailArea,
    trailFiles,
    colorOf,
    outlining,
    opened,
  ]);

  /* The trail is drawn over the city for the moment it is proven. */
  const cityTrails = useMemo(
    () =>
      now?.proven && now.trail !== undefined
        ? [
            {
              id: trails[now.trail].id,
              color: NOW[mode],
              files: trailFiles(now.trail),
            },
          ]
        : [],
    [now, trails, trailFiles, mode],
  );

  const exploredCount = new Set(proven.map((trail) => trailArea[trail])).size;
  const sourceCount = Object.keys(files).length - flatFiles.length;
  const outlined = ground.reduce((sum, item) => sum + item.length, 0);

  const workingArea =
    now?.trail !== undefined ? trailArea[now.trail] : (now?.area ?? -1);
  const caption = useHeld(
    done
      ? {
          key: "done",
          icon: "area",
          title:
            trails.length === 0
              ? `${count(areas.length, "area")} outlined`
              : `${count(areas.length, "area")} outlined, ${exploredCount} explored`,
          detail: "Ask about any part and it gets explored.",
        }
      : !risen || !now
        ? {
            key: "start",
            icon: "start",
            title: "Reading the repository",
            detail: "",
          }
        : now.area !== undefined
          ? {
              key: `area-${now.area}`,
              icon: "area",
              title: areas[now.area].name,
              detail: areas[now.area].description,
            }
          : now.proven && now.trail !== undefined
            ? {
                key: `proven-${now.trail}`,
                icon: "proven",
                title: trails[now.trail].title,
                detail: `Proven with a trail through ${count(trailFiles(now.trail).length, "file")}.`,
              }
            : {
                key: String(moment),
                icon:
                  now.step?.kind === "check" && !now.step.ok
                    ? "failed"
                    : (now.step?.kind ?? "start"),
                title: now.step?.title ?? "",
                detail: now.step?.detail ?? "",
              },
    CAPTION_MS,
  );
  const Icon = ICONS[caption.icon];
  /* The line above the caption: what part of the work this is. It changes only when that does. */
  const about = done
    ? { key: "done", name: "Ready", color: undefined }
    : now?.trail !== undefined
      ? {
          key: `trail-${workingArea}`,
          name: `Exploring ${areas[workingArea]?.name ?? "the code"}`,
          color: workingArea >= 0 ? colorOf(workingArea) : undefined,
        }
      : now?.area !== undefined
        ? {
            key: "areas",
            name: `Outlining the repository, area ${now.area + 1} of ${areas.length}`,
            color: undefined,
          }
        : { key: "repo", name: "Outlining the repository", color: undefined };

  return (
    <div className="relative flex min-h-0 flex-1 overflow-hidden">
      <div
        className={cn(
          "size-full transition-opacity duration-1000",
          cityReady ? "opacity-100" : "opacity-0",
        )}
      >
        <Suspense fallback={null}>
          <SpecCity
            files={files}
            flatFiles={knownTests}
            grown={grown && cityReady}
            sunkFiles={sunkFiles}
            layers={layers}
            onReady={() => setCityReady(true)}
            safeArea={CARD_AREA}
            trails={cityTrails}
          />
        </Suspense>
      </div>
      {/* The city is only for watching. This sheet takes every drag and scroll before the canvas can. */}
      <div
        aria-hidden
        className="absolute inset-0 touch-none"
        onWheel={(event) => event.stopPropagation()}
      />

      <div className="pointer-events-none absolute inset-x-6 top-4 flex justify-center">
        <div className="flex w-full max-w-xl items-start gap-4 rounded-xl border border-border bg-background/95 p-5 shadow-sm">
          <div className="flex size-12 shrink-0 items-center justify-center rounded-lg bg-muted">
            <AnimatePresence initial={false} mode="wait">
              <motion.span
                animate={{ opacity: 1, scale: 1 }}
                aria-hidden
                exit={{ opacity: 0, scale: 0.85 }}
                initial={{ opacity: 0, scale: 0.85 }}
                key={caption.icon}
                transition={{ duration: 0.5, ease: "easeInOut" }}
              >
                <Icon className="size-6" />
              </motion.span>
            </AnimatePresence>
          </div>
          <div
            aria-live="polite"
            className="flex min-h-24 min-w-0 flex-1 flex-col gap-1.5"
          >
            <div className="min-h-5">
              <AnimatePresence initial={false} mode="wait">
                <motion.p
                  animate={{ opacity: 1 }}
                  className="flex items-center gap-2 text-muted-foreground text-sm"
                  exit={{ opacity: 0 }}
                  initial={{ opacity: 0 }}
                  key={about.key}
                  transition={{ duration: 0.6, ease: "easeInOut" }}
                >
                  {about.color ? (
                    <span
                      aria-hidden
                      className="size-2.5 shrink-0 rounded-full"
                      style={{ background: about.color }}
                    />
                  ) : null}
                  {about.name}
                </motion.p>
              </AnimatePresence>
            </div>
            <AnimatePresence initial={false} mode="wait">
              <motion.div
                animate={{ opacity: 1, y: 0 }}
                className="flex flex-col gap-1"
                exit={{ opacity: 0, y: -6 }}
                initial={{ opacity: 0, y: 6 }}
                key={caption.key}
                transition={{ duration: 0.6, ease: "easeInOut" }}
              >
                <p className="truncate font-medium text-xl">{caption.title}</p>
                <p className="line-clamp-2 text-muted-foreground text-sm">
                  {caption.detail}
                </p>
              </motion.div>
            </AnimatePresence>
          </div>
        </div>
      </div>

      <div
        className={cn(
          "absolute top-4 left-4 flex max-h-[calc(100%-2rem)] w-80 flex-col gap-3 rounded-xl border border-border bg-background/95 p-4 shadow-sm transition-opacity duration-1000",
          risen ? "opacity-100" : "opacity-0",
        )}
      >
        <div className="flex items-center gap-2.5">
          <img
            alt=""
            className="size-8 shrink-0 rounded-md border border-border bg-muted"
            height={32}
            src={`https://github.com/${run.repo.split("/")[0]}.png?size=64`}
            width={32}
          />
          <p className="truncate font-medium text-base">{run.repo}</p>
        </div>
        {done ? (
          <motion.p
            animate={{ opacity: 1 }}
            className="text-sm"
            initial={{ opacity: 0 }}
            transition={{ duration: 0.8 }}
          >
            {`The outline covers ${outlined.toLocaleString("en-US")} of ${count(sourceCount, "source file")}.${trails.length === 0 ? "" : ` ${count(proven.length, "trail")} ${proven.length === 1 ? "is" : "are"} checked against the code.`}`}
          </motion.p>
        ) : null}
        {named > 0 ? (
          <ul
            aria-label="Areas"
            className="-mx-2 -mb-2 flex min-h-0 flex-col overflow-hidden border-border border-t pt-2"
          >
            {areas.slice(0, named).map((item, area) => {
              const made = trailsIn(area);
              return (
                <motion.li
                  animate={{ opacity: 1 }}
                  className={cn(
                    "flex items-center gap-2 rounded-md px-2 py-1.5 text-sm transition-colors duration-700",
                    workingArea === area && "bg-muted",
                  )}
                  initial={{ opacity: 0 }}
                  key={item.id}
                  transition={{ duration: 0.8 }}
                >
                  {/* A ring is an area that is only outlined. It fills when a trail is proven in it. */}
                  <span
                    aria-hidden
                    className="size-2.5 shrink-0 rounded-full border-2 transition-colors duration-700"
                    style={{
                      borderColor: colorOf(area),
                      background: made > 0 ? colorOf(area) : "transparent",
                    }}
                  />
                  <span
                    className={cn(
                      "min-w-0 flex-1 truncate transition-colors duration-700",
                      made === 0 && "text-muted-foreground",
                    )}
                  >
                    {item.name}
                  </span>
                  {made > 0 ? (
                    <motion.span
                      animate={{ opacity: 1 }}
                      className="whitespace-nowrap font-medium tabular-nums"
                      initial={{ opacity: 0 }}
                      key={made}
                      transition={{ duration: 0.6 }}
                    >
                      {count(made, "trail")}
                    </motion.span>
                  ) : null}
                </motion.li>
              );
            })}
          </ul>
        ) : null}
      </div>
    </div>
  );
}
