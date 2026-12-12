/*
 * Kept apart from the map itself so the grouping screen can colour its legend without loading the
 * map package.
 */

/** One model's files on the map. */
export type MapLayer = {
  id: string;
  name: string;
  color: string;
  files: string[];
};

/**
 * Eight hues told apart with and without colour vision, in a fixed order. A ninth group is not given
 * a ninth hue: it is drawn in `OTHER`, and choosing it on the screen shows it alone.
 */
export const LAYER_COLORS = {
  light: [
    "#257de0",
    "#f47230",
    "#00b894",
    "#f2a600",
    "#ee7fac",
    "#008a17",
    "#6a4ce2",
    "#ec4647",
  ],
  dark: [
    "#338ced",
    "#e76624",
    "#00a888",
    "#d28e05",
    "#e24d8b",
    "#0aac23",
    "#9887ef",
    "#eb6263",
  ],
};

export const OTHER = { light: "#6b6b6b", dark: "#a3a3a3" };

export function isDark() {
  return (
    typeof document !== "undefined" &&
    document.documentElement.classList.contains("dark")
  );
}
