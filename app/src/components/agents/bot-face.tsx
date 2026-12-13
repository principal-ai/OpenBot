import { FileCityBotAvatar } from "@principal-ai/logo-component";
import { useSyncExternalStore } from "react";
import { orbPalette } from "@/lib/orb-palette";

/*
 * The face is an SVG whose colours are mixed in JavaScript, so it takes hex values and cannot read
 * the page's tokens. `ink` is the neutral the eyes and the faint grid derive from; `panel` is the
 * disc behind them.
 */
const SURFACE = {
  light: { ink: "#18181b", panel: "#ececf1" },
  dark: { ink: "#f8fafc", panel: "#1b1b21" },
};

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

/**
 * A Bot drawn as its file-city face, in the colour its seed picks (`orbPalette`), so a Bot keeps
 * the colour its orb had and renaming it changes nothing.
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
  const dark = useSyncExternalStore(subscribeToTheme, isDark, () => false);
  const surface = dark ? SURFACE.dark : SURFACE.light;

  return (
    <span
      role="img"
      aria-label={name}
      data-variant="face"
      className="inline-flex shrink-0 rounded-[22.37%] ring-1 ring-foreground/10"
      style={{ height: size, width: size }}
    >
      {/* The drawing labels itself as a face; hidden so the Bot is announced once, by name. */}
      <span aria-hidden="true" className="contents">
        <FileCityBotAvatar
          animated
          background={surface.panel}
          color={surface.ink}
          expression={
            state === "working"
              ? "thinking"
              : state === "waiting"
                ? "neutral"
                : "happy"
          }
          primary={orbPalette(seed).c2}
          seed={seed}
          size={size}
        />
      </span>
    </span>
  );
}
