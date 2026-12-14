import {
  type BotExpression,
  FileCityBotAvatar,
} from "@principal-ai/logo-component";
import { useSyncExternalStore } from "react";
import { ORB_PALETTES, orbPalette } from "@/lib/orb-palette";

/*
 * The face and the logo are SVGs whose colours are mixed in JavaScript, so they take hex values and
 * cannot read the page's tokens. `ink` is the neutral the eyes and the faint grid derive from;
 * `panel` is the disc behind them.
 */
const SURFACE = {
  light: { ink: "#18181b", panel: "#ececf1" },
  dark: { ink: "#f8fafc", panel: "#1b1b21" },
};

/** Principal AI's own colour: periwinkle, for the logo and for a face that is no Bot's. */
export const BRAND_COLOR = ORB_PALETTES[2].c2;

function subscribeToTheme(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class"],
  });
  return () => observer.disconnect();
}

function isDark() {
  return document.documentElement.classList.contains("dark");
}

/** The hex colours a file-city drawing sits on, in the page's current theme. */
export function useFaceSurface() {
  const dark = useSyncExternalStore(subscribeToTheme, isDark, () => false);
  return dark ? SURFACE.dark : SURFACE.light;
}

/** What a face can be doing. A Bot's own states are the first three. */
export type FaceState = "idle" | "working" | "waiting" | "listening" | "done";

const EXPRESSION: Record<FaceState, BotExpression> = {
  idle: "happy",
  working: "thinking",
  waiting: "neutral",
  listening: "neutral",
  done: "wink",
};

/**
 * The file-city face alone, with no name of its own: for a picture that is labelled around it, or
 * a control that names itself. With a `seed` it is that Bot's face in that Bot's colour; without
 * one it is Principal AI's, in the brand's. `still` holds it, as reduced motion does.
 */
export function Face({
  seed,
  size,
  state = "idle",
  still = false,
}: {
  seed?: string;
  size: number;
  state?: FaceState;
  still?: boolean;
}) {
  const surface = useFaceSurface();
  return (
    <span
      aria-hidden="true"
      data-face={seed ? "bot" : "product"}
      data-state={state}
      className="inline-flex shrink-0 rounded-[22.37%] ring-1 ring-foreground/10"
      style={{ height: size, width: size }}
    >
      <FileCityBotAvatar
        animated={!still}
        background={surface.panel}
        color={surface.ink}
        expression={EXPRESSION[state]}
        primary={seed ? orbPalette(seed).c2 : BRAND_COLOR}
        seed={seed ?? "principal-ai"}
        size={size}
      />
    </span>
  );
}

/**
 * A Bot drawn as its file-city face, in the colour its seed picks (`orbPalette`), so renaming it
 * changes nothing.
 *
 * The face blinks, and follows what the Bot is doing: a working Bot looks up and pulses its mouth,
 * a Bot waiting on a person looks straight at them. The component stops all of it under reduced
 * motion.
 */
export function BotFace({
  seed,
  name,
  size = 32,
  state = "idle",
}: {
  seed: string;
  name: string;
  size?: number;
  state?: "idle" | "working" | "waiting";
}) {
  return (
    <span
      role="img"
      aria-label={name}
      data-variant="face"
      className="inline-flex shrink-0"
      style={{ height: size, width: size }}
    >
      {/* Hidden so the Bot is announced once, by name. */}
      <Face seed={seed} size={size} state={state} />
    </span>
  );
}
