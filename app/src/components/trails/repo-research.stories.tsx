import type { Meta, StoryObj } from "@storybook/react-vite";
import { RepoResearch, type RepoResearchRun } from "./repo-research";
import RUN from "./repo-research.fixture.json";

/*
 * A real run, recorded. A Bot was run once, locally, on the whole of earendil-works/pi: it chose
 * seven subsystems and proved each with a trail that passed the check. The fixture is every tool
 * call of that run, in order, with the repository's files at the commit it read. Nothing was
 * published.
 */
const run = RUN as RepoResearchRun;

const meta = {
  title: "Trails/RepoResearch",
  component: RepoResearch,
  parameters: { layout: "fullscreen" },
  args: { run },
  decorators: [
    (Story) => (
      <div className="flex h-svh flex-col bg-background">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof RepoResearch>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The whole run, from reading the repository to seven proven subsystems. */
export const Watching: Story = {};

/** Part of the way: three subsystems proven, the fourth being read. */
export const PartWay: Story = { args: { startAt: 52, playing: false } };

/** Every subsystem proven. */
export const Finished: Story = { args: { startAt: 9999, playing: false } };
