import type { Meta, StoryObj } from "@storybook/react-vite";
import REPO_FILES from "./repo-files.fixture.json";
import RUN from "./research-run.fixture.json";
import { type ResearchRun, TrailResearch } from "./trail-research";

/*
 * A real run, recorded. Trail Builder's instructions were run once, locally, on
 * earendil-works/pi pull request 12574, stopping before the trail is published. The fixture is
 * every tool call of that run, in order, as a step.
 */
const run = RUN as ResearchRun;

const meta = {
  title: "Trails/TrailResearch",
  component: TrailResearch,
  parameters: { layout: "fullscreen" },
  args: { run, files: REPO_FILES["earendil-works/pi"] },
  decorators: [
    (Story) => (
      <div className="flex h-svh flex-col bg-background">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof TrailResearch>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The whole run, from the pull request to the checked trail. */
export const Watching: Story = {};

/** One search, held still: what it found is lit in the city. */
export const ASearch: Story = { args: { startAt: 4, playing: false } };

/** The trail is written and checked. */
export const Finished: Story = {
  args: { startAt: run.steps.length, playing: false },
};
