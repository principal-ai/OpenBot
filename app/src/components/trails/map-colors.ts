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

/** The 3D city is a canvas, so it takes its colours as values and cannot read the page's tokens. */
export const CITY_SURFACE = {
  light: {
    canvas: "#ffffff",
    building: "#d4d4d8",
    test: "#ececef",
    text: "#52525b",
  },
  dark: {
    canvas: "#191919",
    building: "#454545",
    test: "#2a2a2a",
    text: "#a3a3a3",
  },
};

/**
 * A test, or something only tests use, judged from the path alone: a `test`, `tests`, `__tests__`,
 * `__mocks__`, `e2e`, `fixtures` or `testdata` folder, or a name like `x.test.ts`, `x.spec.ts` or
 * `x_test.go`. A trail follows code that runs for a person, so these are drawn flat and left out
 * of the count of files trails could pass through.
 */
export const TEST_FILE =
  /(^|\/)(tests?|__tests__|__mocks__|e2e|fixtures?|testdata|spec)(\/|$)|\.(test|spec|e2e)\.[a-z]+$|(^|\/)test[-_.][^/]*$|_test\.[a-z]+$/i;

/** A colour part of the way from one hex colour to another, `at` from 0 to 1. */
export function mix(from: string, to: string, at: number) {
  const part = (hex: string, index: number) =>
    Number.parseInt(hex.slice(1 + index * 2, 3 + index * 2), 16);
  return `#${[0, 1, 2]
    .map((index) =>
      Math.round(part(from, index) + (part(to, index) - part(from, index)) * at)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

/** The kinds of test file, each set aside as one batch. The first that matches a path names it. */
export const TEST_KINDS: { id: string; label: string; match: RegExp }[] = [
  {
    id: "fixtures",
    label: "fixtures and snapshots",
    match: /(^|\/)(fixtures?|testdata|__snapshots__)(\/|$)|\.snap$/i,
  },
  { id: "mocks", label: "mocks", match: /(^|\/)(__mocks__|mocks?)(\/|$)/i },
  {
    id: "e2e",
    label: "end-to-end tests",
    match: /(^|\/)e2e(\/|$)|\.e2e\./i,
  },
  {
    id: "examples",
    label: "examples the tests run",
    match: /(^|\/)examples?(\/|$)/i,
  },
  {
    id: "tests",
    label: "test files",
    match: /\.(test|spec)\.[a-z]+$|_test\.[a-z]+$/i,
  },
  { id: "helpers", label: "test helpers", match: /./ },
];
