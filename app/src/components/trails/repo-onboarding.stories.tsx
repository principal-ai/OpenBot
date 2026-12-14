import type { Meta, StoryObj } from "@storybook/react-vite";
import { type OnboardingRun, RepoOnboarding } from "./repo-onboarding";
import RUN from "./repo-onboarding.fixture.json";

/*
 * Two real runs on earendil-works/pi, recorded locally. Nothing was published.
 *
 * The outline run named twenty areas in thirteen seconds, from the manifests and folders alone.
 * The trails run followed seven flows through the code and checked each one. The fixture holds
 * both, with the repository's files at the commit they read.
 */
const run = RUN as OnboardingRun;

const meta = {
  title: "Trails/RepoOnboarding",
  component: RepoOnboarding,
  parameters: { layout: "fullscreen" },
  args: { run },
  decorators: [
    (Story) => (
      <div className="flex h-svh flex-col bg-background">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof RepoOnboarding>;

/** Files that would draw a building and say nothing about the code. */
const NOT_CODE =
  /\.(png|jpe?g|gif|webp|svg|ico|icns|pdf|woff2?|ttf|otf|mp4|mov|zip|gz|lock|snap|map)$|(^|\/)(package-lock\.json|bun\.lockb?|pnpm-lock\.yaml)$/i;

const TALLEST = 48_000;

/**
 * A repository's stored outline and its files, read from the trails site, as a run with no recorded
 * steps and no trails yet. The site serves its own pages only, so from Storybook this needs a copy
 * of it that allows other addresses: pass one as `?site=` in the address.
 */
async function fromSite(repo: string): Promise<OnboardingRun> {
  const site =
    new URLSearchParams(location.search).get("site") ??
    "https://dev-feed.dev-feed.workers.dev";
  const read = async (path: string) => {
    const response = await fetch(`${site}/api/${repo}/${path}`);
    if (!response.ok) throw new Error(`${path}: ${response.status}`);
    return response.json();
  };
  const [{ outline }, tree] = await Promise.all([
    read("outline"),
    read("tree"),
  ]);
  const folders: string[] = outline.areas.flatMap(
    (area: { folders: string[] }) => area.folders,
  );
  const files: Record<string, number> = {};
  for (const file of tree.files as { path: string; size?: number }[])
    if (
      !NOT_CODE.test(file.path) &&
      folders.some(
        (folder) => file.path === folder || file.path.startsWith(`${folder}/`),
      )
    )
      // A generated file or a data file would stand far above the rest.
      files[file.path] = Math.min(file.size ?? 0, TALLEST);
  return {
    repo,
    files,
    outline: { seconds: 0, steps: [], areas: outline.areas },
    trails: { seconds: 0, items: [] },
  };
}

export default meta;
type Story = StoryObj<typeof meta>;

/** The whole thing: the outline, then the first trails. */
export const Watching: Story = {};

/** Every area is named and none is explored yet. */
export const Outlined: Story = { args: { startAt: 26, playing: false } };

/** The outline run is listing files: the ones it has seen stand up, the rest lie flat. */
export const ListingFiles: Story = { args: { startAt: 4, playing: false } };

/** Part of the way through the first trails. */
export const Exploring: Story = { args: { startAt: 74, playing: false } };

/** The outline and the first trails are done. */
export const Ready: Story = { args: { startAt: 9999, playing: false } };

/** The outline the site has stored for a repository, with nothing recorded: what a first real run gives. */
export const FromTheSite: Story = {
  loaders: [async () => ({ run: await fromSite("earendil-works/pi") })],
  render: (args, { loaded }) => <RepoOnboarding {...args} run={loaded.run} />,
};
