import {
  IconBook,
  IconCheck,
  IconFileText,
  IconFolders,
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
 * The screen where a person watches a repository being mapped into subsystems.
 *
 * A sketch, played from a recording. A Bot was run once on a whole repository: it read the
 * repository, chose the subsystems itself, and proved each one with a trail that passed the same
 * check a pull request's trail does. Every tool call was kept, with when it happened. `moment`
 * walks through them. Nothing here talks to a server.
 *
 * The city shows each step as it happens: a search lights what it looked in, reading lights the
 * file read. When a subsystem's trail passes the check, the folders it lives in take its colour
 * and the trail is drawn. The card at the top says the same in words, more slowly: it holds each
 * line long enough to read, so it names fewer steps than the city shows.
 */

export type RepoResearchStep = {
  kind: "search" | "read" | "look" | "write" | "check";
  title: string;
  detail: string;
  /** For a check: whether every function and line was found. */
  ok?: boolean;
  files: string[];
  /** Seconds into the run. */
  at: number;
};

export type RepoResearchRun = {
  repo: string;
  seconds: number;
  /** What the Bot read before it chose the subsystems. */
  opening: RepoResearchStep[];
  subsystems: {
    id: string;
    name: string;
    description: string;
    folders: string[];
    /** What its trail says happens. */
    title: string;
    components: { symbol: string; file: string }[];
    steps: RepoResearchStep[];
  }[];
  /** Every file in the repository at the commit the run read: its path and size in bytes. */
  files: Record<string, number>;
};

const ICONS = {
  search: IconSearch,
  read: IconFileText,
  look: IconFolders,
  write: IconPencil,
  check: IconShieldCheck,
  failed: IconShieldX,
  proven: IconRoute,
  start: IconBook,
};

const NOW = { light: "#18181b", dark: "#fafafa" };
const CARD_AREA = { top: 0.14 };
/** How long the city takes to rise, as `spec-city` grows it, and a breath more. */
const RISE_MS = 2700;
/** The least time a line stays on the card at the top. */
const CAPTION_MS = 2800;
/** How long the city shows one search or one read. Writing, checking and a proven trail get longer. */
const STEP_MS = 1400;
const SLOW_MS = 3000;
const PROVEN_MS = 4200;

type Moment = {
  /** The subsystem being worked on, or -1 while the repository is read. */
  sub: number;
  step?: RepoResearchStep;
  /** The trail has passed its check: the subsystem takes its place in the city. */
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

export function RepoResearch({
  run,
  startAt = 0,
  playing = true,
}: {
  run: RepoResearchRun;
  /** The moment to start on. A large number is the finished map. */
  startAt?: number;
  playing?: boolean;
}) {
  const files = run.files;
  const mode = isDark() ? "dark" : "light";

  const moments = useMemo<Moment[]>(() => {
    const paced = (step: RepoResearchStep) =>
      step.kind === "write" || step.kind === "check" ? SLOW_MS : STEP_MS;
    return [
      ...run.opening.map((step) => ({ sub: -1, step, ms: SLOW_MS })),
      ...run.subsystems.flatMap((item, sub) => [
        ...item.steps.map((step) => ({ sub, step, ms: paced(step) })),
        { sub, proven: true, ms: PROVEN_MS },
      ]),
    ];
  }, [run]);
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
    (sub: number) => LAYER_COLORS[mode][sub % LAYER_COLORS[mode].length],
    [mode],
  );

  const flatFiles = useMemo(
    () => Object.keys(files).filter((path) => TEST_FILE.test(path)),
    [files],
  );

  /*
   * Which subsystem each source file belongs to: the one whose folder holds it. Where two
   * subsystems' folders nest, the deeper folder wins.
   */
  const ground = useMemo(() => {
    const owned = run.subsystems.map(() => [] as string[]);
    for (const path of Object.keys(files)) {
      if (TEST_FILE.test(path)) continue;
      let best = -1;
      let depth = 0;
      run.subsystems.forEach((item, sub) => {
        for (const folder of item.folders)
          if (path.startsWith(`${folder}/`) && folder.length > depth) {
            best = sub;
            depth = folder.length;
          }
      });
      if (best >= 0) owned[best].push(path);
    }
    return owned;
  }, [run, files]);

  /* The subsystems whose trail has passed its check, in the order they were proven. */
  const proven = useMemo(() => {
    const seen: number[] = [];
    moments.slice(0, moment + 1).forEach((item) => {
      if (item.proven && !seen.includes(item.sub)) seen.push(item.sub);
    });
    return done ? run.subsystems.map((_, sub) => sub) : seen;
  }, [moments, moment, done, run]);

  /* What the Bot has read so far for the subsystem it is on. */
  const readSoFar = useMemo(() => {
    if (!now || now.sub < 0 || now.proven) return [];
    const first = moments.findIndex((item) => item.sub === now.sub);
    const set = new Set<string>();
    for (const item of moments.slice(first, moment))
      for (const file of item.step?.files ?? [])
        if (file in files) set.add(file);
    return [...set];
  }, [moments, moment, now, files]);

  const trailOf = useCallback(
    (sub: number) => [
      ...new Set(run.subsystems[sub].components.map((item) => item.file)),
    ],
    [run],
  );

  const layers = useMemo<MapLayer[]>(() => {
    const plain = CITY_SURFACE[mode].building;
    const out: MapLayer[] = [];
    if (now?.step && risen) {
      // A search lights where it looked in amber. Reading lights the file in the subsystem's colour.
      const color =
        now.step.kind === "search" || now.sub < 0
          ? LAYER_COLORS[mode][3]
          : colorOf(now.sub);
      out.push({
        id: "now",
        name: now.step.title,
        color,
        files: now.step.files.filter((file) => file in files),
      });
    }
    if (now && now.sub >= 0 && !now.proven)
      out.push({
        id: "reading",
        name: "Read so far",
        color: mix(plain, colorOf(now.sub), 0.55),
        files: readSoFar,
      });
    for (const sub of proven) {
      out.push({
        id: `trail-${sub}`,
        name: run.subsystems[sub].name,
        color: colorOf(sub),
        files: trailOf(sub).filter((file) => file in files),
      });
      out.push({
        id: `ground-${sub}`,
        name: run.subsystems[sub].name,
        color: mix(plain, colorOf(sub), 0.38),
        files: ground[sub],
      });
    }
    return out;
  }, [
    mode,
    now,
    risen,
    readSoFar,
    proven,
    ground,
    files,
    run,
    colorOf,
    trailOf,
  ]);

  /* The trail is drawn over the city for the moment it is proven. */
  const cityTrails = useMemo(
    () =>
      now?.proven
        ? [
            {
              id: run.subsystems[now.sub].id,
              color: NOW[mode],
              files: [
                ...new Set(
                  run.subsystems[now.sub].components.map((item) => item.file),
                ),
              ].filter((file) => file in files),
            },
          ]
        : [],
    [now, run, mode, files],
  );

  const covered = proven.reduce((sum, sub) => sum + ground[sub].length, 0);
  const sourceCount = Object.keys(files).length - flatFiles.length;
  const minutes = Math.floor(run.seconds / 60);

  const subsystem = now && now.sub >= 0 ? run.subsystems[now.sub] : null;
  const caption = useHeld(
    done
      ? {
          key: "done",
          icon: "proven",
          title: `${count(run.subsystems.length, "subsystem")}, each proven with a trail`,
          detail: `Mapped in ${count(minutes, "minute")} ${run.seconds % 60} seconds.`,
        }
      : !risen || !now
        ? {
            key: "start",
            icon: "start",
            title: "Reading the repository",
            detail: "",
          }
        : now.proven && subsystem
          ? {
              key: `proven-${now.sub}`,
              icon: "proven",
              title: subsystem.title,
              detail: `Proven with a trail through ${count(trailOf(now.sub).length, "file")}.`,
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
  /* The line above the caption: which subsystem this is about. It changes only when that does. */
  const about = done
    ? { key: "done", name: run.repo, color: undefined }
    : subsystem
      ? {
          key: subsystem.id,
          name: subsystem.name,
          color: colorOf(now?.sub ?? 0),
        }
      : { key: "repo", name: "The whole repository", color: undefined };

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
            flatFiles={flatFiles}
            grown={grown && cityReady}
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
            className="flex min-h-20 min-w-0 flex-1 flex-col gap-1.5"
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
                <p className="truncate text-muted-foreground text-sm">
                  {caption.detail}
                </p>
              </motion.div>
            </AnimatePresence>
          </div>
        </div>
      </div>

      <div
        className={cn(
          "absolute top-4 left-4 flex w-96 flex-col gap-3 rounded-xl border border-border bg-background/95 p-4 shadow-sm transition-opacity duration-1000",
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
            {`The subsystems cover ${covered.toLocaleString("en-US")} of ${count(sourceCount, "source file")}. The rest is not mapped yet.`}
          </motion.p>
        ) : null}
      </div>

      {proven.length > 0 ? (
        <ul
          aria-label="Subsystems proven so far"
          className="absolute top-4 right-4 flex max-h-[70%] w-72 flex-col overflow-hidden rounded-xl border border-border bg-background/95 p-2 shadow-sm"
        >
          {proven.map((sub) => (
            <motion.li
              animate={{ opacity: 1 }}
              className={cn(
                "flex items-center gap-2 rounded-md px-2 py-1.5 text-sm transition-colors duration-700",
                now?.proven && now.sub === sub && "bg-muted",
              )}
              initial={{ opacity: 0 }}
              key={run.subsystems[sub].id}
              transition={{ duration: 0.8 }}
            >
              <span
                aria-hidden
                className="size-2.5 shrink-0 rounded-full"
                style={{ background: colorOf(sub) }}
              />
              <span className="min-w-0 flex-1 truncate">
                {run.subsystems[sub].name}
              </span>
              <IconCheck
                aria-label="Proven with a trail"
                className="size-4 shrink-0 text-muted-foreground"
              />
            </motion.li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
