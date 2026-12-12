import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { type RepoGrouping, TrailGrouping } from "./grouping";
import { GROUPING_FIXTURE } from "./grouping.fixture";
import REPO_FILES from "./repo-files.fixture.json";

/** The fixture ends on this day, so "Last 7 days" counts back from it. */
const now = Date.parse("2026-12-06T18:00:00Z");

const opencode = GROUPING_FIXTURE.filter(
  (repo) => repo.repo === "anomalyco/opencode",
);

const pi = GROUPING_FIXTURE.find(
  (repo) => repo.repo === "earendil-works/pi",
) as RepoGrouping;

const meta = {
  title: "Trails/TrailGrouping",
  component: TrailGrouping,
  parameters: { layout: "fullscreen" },
  args: { repos: GROUPING_FIXTURE, files: REPO_FILES, now },
  decorators: [
    // `PageShell` fills a column that is exactly the window's height and scrolls inside it.
    (Story) => (
      <div className="flex h-svh flex-col bg-background">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof TrailGrouping>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Every subsystem model, closed. Opening one shows the trails the automatic sorting filed in it. */
export const AllTrails: Story = {};

/** Two models opened to show their trails. */
export const TwoModelsOpen: Story = {
  args: { open: ["retry-and-overflow", "provider-adapters"] },
};

/** Only the trails the sorting was under 80% sure of: the ones a person should look at first. */
export const UnsureOnly: Story = {
  args: { repos: opencode, filters: { unsure: true } },
};

/** Without a file list there is no map, only the groups. */
export const WithoutTheMap: Story = { args: { files: undefined } };

/** A filter narrows every model at once, and a model it empties is hidden. */
export const BugFixesThisWeek: Story = {
  args: { filters: { kind: "bug-fix", days: 7 } },
};

/** Nothing matches the filters. */
export const NoMatches: Story = {
  args: { filters: { kind: "performance", author: "nobody" } },
};

/** A trail that fits no model gets its own group at the bottom, and a model with no trails says so. */
export const NoModelFitsAndAnEmptyModel: Story = {
  args: {
    repos: [
      {
        ...pi,
        models: [
          ...pi.models,
          {
            id: "telemetry",
            description: "Recording usage events and sending them out",
          },
        ],
        trails: pi.trails.map((trail, index) =>
          index === 0
            ? { ...trail, model: "none-of-these", confidence: 0.44 }
            : trail,
        ),
      },
    ],
  },
};

/** No trails have been published. */
export const NoTrails: Story = { args: { repos: [] } };

/** Moving an unsure trail settles it, and the screen offers the changes to copy. */
export const MoveATrail: Story = {
  args: { repos: opencode, filters: { unsure: true } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const page = within(canvasElement.ownerDocument.body);
    for (const model of canvas.getAllByRole("button", { name: /unsure/ }))
      await userEvent.click(model);
    const rows = canvas.getAllByRole("button", { name: /% sure/ });
    await userEvent.click(rows[0]);
    await userEvent.click(
      await page.findByRole("combobox", { name: "Subsystem model" }),
    );
    await userEvent.click(
      await page.findByRole("option", { name: "No model fits" }),
    );
    await userEvent.click(page.getByRole("button", { name: "Move trail" }));
    await expect(
      await canvas.findByText("You made 1 change. It is not saved yet."),
    ).toBeVisible();
    await expect(
      canvas.getAllByRole("button", { name: /% sure/ }),
    ).toHaveLength(rows.length - 1);
  },
};
