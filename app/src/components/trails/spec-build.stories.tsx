import type { Meta, StoryObj } from "@storybook/react-vite";
import type { RepoGrouping } from "./grouping";
import { GROUPING_FIXTURE } from "./grouping.fixture";
import REPO_FILES from "./repo-files.fixture.json";
import { READING, SpecBuild, START } from "./spec-build";

const pi = GROUPING_FIXTURE.find(
  (repo) => repo.repo === "earendil-works/pi",
) as RepoGrouping;

const opencode = GROUPING_FIXTURE.find(
  (repo) => repo.repo === "anomalyco/opencode",
) as RepoGrouping;

const meta = {
  title: "Trails/SpecBuild",
  component: SpecBuild,
  parameters: { layout: "fullscreen" },
  args: {
    repo: pi,
    files: REPO_FILES["earendil-works/pi"],
  },
  decorators: [
    (Story) => (
      <div className="flex h-svh flex-col bg-background">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof SpecBuild>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The whole experience: give a repository, watch the city rise and the spec get written. */
export const FromTheStart: Story = {};

/** The same, already running, for watching the pace without clicking. */
export const Watching: Story = { args: { startAt: READING } };

/** A larger repository with more trails. */
export const WatchingALargerRepository: Story = {
  args: {
    repo: opencode,
    files: REPO_FILES["anomalyco/opencode"],
    startAt: READING,
  },
};

/** Before a repository is given. */
export const Start: Story = { args: { startAt: START, playing: false } };

/** The repository has been read and no trail has landed. */
export const ReadingTheRepository: Story = {
  args: { startAt: READING, playing: false },
};

/** One moment part of the way through, held still. */
export const PartWay: Story = { args: { startAt: 11, playing: false } };

/** Every trail has landed and the spec can be copied. */
export const Finished: Story = {
  args: { startAt: pi.trails.length, playing: false },
};
