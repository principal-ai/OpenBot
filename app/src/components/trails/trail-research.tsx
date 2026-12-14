import {
  IconCheck,
  IconCloudDownload,
  IconFileText,
  IconGitCompare,
  IconGitPullRequest,
  IconPencil,
  IconRoute,
  IconSearch,
  IconShieldCheck,
} from "@tabler/icons-react";
import { AnimatePresence, motion } from "motion/react";
import { lazy, Suspense, useEffect, useMemo, useState } from "react";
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
 * The screen where a person watches the research behind one trail.
 *
 * A sketch, played from a recording. Trail Builder's own instructions were run once on a real
 * pull request and every tool call it made was kept: what it searched for, which files it read,
 * what it wrote and how the check went. `position` walks through those steps. Nothing here talks
 * to a server.
 *
 * It shows one thing at a time: the step in words at the top, and in the city the files that step
 * touched. Files the Bot has already read stay softly lit, so the part of the repository it needed
 * grows as it works.
 */

export type ResearchStep = {
  kind:
    | "pr"
    | "fetch"
    | "diff"
    | "search"
    | "read"
    | "write"
    | "check"
    | "other";
  title: string;
  detail?: string;
  /** For a check: whether every function and line was found. */
  ok?: boolean;
  /** The repository files this step touched. */
  files: string[];
};

export type ResearchRun = {
  repo: string;
  pr: number;
  prTitle: string;
  /** What the Bot ended up writing. */
  title: string;
  description: string;
  components: { symbol: string; file: string; purpose: string }[];
  seconds: number;
  steps: ResearchStep[];
};

const STEPS = {
  pr: { icon: IconGitPullRequest, label: "Pull request" },
  fetch: { icon: IconCloudDownload, label: "Code" },
  diff: { icon: IconGitCompare, label: "The change" },
  search: { icon: IconSearch, label: "Search" },
  read: { icon: IconFileText, label: "Read" },
  write: { icon: IconPencil, label: "Write" },
  check: { icon: IconShieldCheck, label: "Check" },
  other: { icon: IconFileText, label: "Work" },
  done: { icon: IconRoute, label: "Trail" },
};

const NOW = { light: "#18181b", dark: "#fafafa" };
const CARD_AREA = { top: 0.14 };
/** How long the city takes to rise, as `spec-city` grows it, and a breath more. */
const RISE_MS = 2700;

export function TrailResearch({
  run,
  files,
  startAt = 0,
  playing = true,
  stepMs = 3400,
}: {
  run: ResearchRun;
  /** Every file in the repository: its path and its size in bytes. */
  files: Record<string, number>;
  /** The step to start on. The step count is the finished trail. */
  startAt?: number;
  playing?: boolean;
  stepMs?: number;
}) {
  const total = run.steps.length;
  const [position, setPosition] = useState(Math.min(startAt, total));
  const [cityReady, setCityReady] = useState(false);
  const [grown, setGrown] = useState(false);
  const [risen, setRisen] = useState(false);
  const mode = isDark() ? "dark" : "light";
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

  // The steps wait for the city: the first one is timed from when it has risen.
  useEffect(() => {
    if (!playing || !risen || position >= total) return;
    const timer = setTimeout(() => setPosition((at) => at + 1), stepMs);
    return () => clearTimeout(timer);
  }, [playing, risen, position, total, stepMs]);

  const done = position >= total;
  const step = done ? null : run.steps[position];
  const flatFiles = useMemo(
    () => Object.keys(files).filter((path) => TEST_FILE.test(path)),
    [files],
  );

  /* Every file a finished step read or changed: the part of the repository the Bot needed so far. */
  const known = useMemo(() => {
    const set = new Set<string>();
    for (const past of run.steps.slice(0, position))
      if (past.kind === "read" || past.kind === "diff")
        for (const file of past.files) if (file in files) set.add(file);
    return [...set];
  }, [run, position, files]);

  const trailFiles = useMemo(
    () => [...new Set(run.components.map((item) => item.file))],
    [run],
  );

  const layers = useMemo<MapLayer[]>(() => {
    const accent = LAYER_COLORS[mode];
    const soft = mix(CITY_SURFACE[mode].building, accent[0], 0.45);
    const settled = { id: "known", name: "Read", color: soft, files: known };
    if (done)
      return [
        { id: "trail", name: "Trail", color: accent[0], files: trailFiles },
        settled,
      ];
    if (!step || !risen) return [settled];
    // A search lights what it found in amber. Reading, and the change itself, light in blue.
    const color =
      step.kind === "search"
        ? accent[3]
        : step.kind === "write" || step.kind === "check"
          ? accent[2]
          : accent[0];
    const lit =
      step.kind === "write" || step.kind === "check" ? trailFiles : step.files;
    return [
      {
        id: "now",
        name: step.title,
        color,
        files: lit.filter((file) => file in files),
      },
      settled,
    ];
  }, [mode, known, done, step, risen, trailFiles, files]);

  const cityTrails = useMemo(
    () => (done ? [{ id: "trail", color: NOW[mode], files: trailFiles }] : []),
    [done, trailFiles, mode],
  );

  const shown = done
    ? {
        key: "done",
        step: "done" as const,
        title: run.title,
        detail: `Written in ${Math.round(run.seconds / 60)} minutes from ${known.length} files.`,
      }
    : !risen || !step
      ? {
          key: "start",
          step: "pr" as const,
          title: run.prTitle,
          detail: `Pull request #${run.pr}`,
        }
      : {
          key: String(position),
          step: step.kind,
          title: step.title,
          detail: step.detail ?? "",
        };
  const Icon = STEPS[shown.step].icon;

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
                key={shown.step}
                transition={{ duration: 0.6, ease: "easeInOut" }}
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
                  className="text-muted-foreground text-sm"
                  exit={{ opacity: 0 }}
                  initial={{ opacity: 0 }}
                  key={shown.step}
                  transition={{ duration: 0.6, ease: "easeInOut" }}
                >
                  {STEPS[shown.step].label}
                </motion.p>
              </AnimatePresence>
            </div>
            <AnimatePresence initial={false} mode="wait">
              <motion.div
                animate={{ opacity: 1, y: 0 }}
                className="flex flex-col gap-1"
                exit={{ opacity: 0, y: -6 }}
                initial={{ opacity: 0, y: 6 }}
                key={shown.key}
                transition={{ duration: 0.7, ease: "easeInOut" }}
              >
                <p className="truncate font-medium text-xl">{shown.title}</p>
                <p className="truncate text-muted-foreground text-sm">
                  {shown.detail}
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
        <p className="text-sm">
          <span className="text-muted-foreground">{`#${run.pr} `}</span>
          {run.prTitle}
        </p>
      </div>

      {known.length > 0 ? (
        <ul
          aria-label="Files read so far"
          className="absolute top-4 right-4 flex max-h-[70%] w-72 flex-col overflow-hidden rounded-xl border border-border bg-background/95 p-2 shadow-sm"
        >
          {known.map((file) => (
            <motion.li
              animate={{ opacity: 1 }}
              className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm"
              initial={{ opacity: 0 }}
              key={file}
              title={file}
              transition={{ duration: 0.8 }}
            >
              {done && trailFiles.includes(file) ? (
                <IconCheck
                  aria-label="In the trail"
                  className="size-4 shrink-0"
                />
              ) : (
                <IconFileText
                  aria-hidden
                  className="size-4 shrink-0 text-muted-foreground"
                />
              )}
              <span className="min-w-0 flex-1 truncate">
                {file.split("/").at(-1)}
              </span>
            </motion.li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
