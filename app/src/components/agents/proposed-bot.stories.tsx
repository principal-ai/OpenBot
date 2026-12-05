import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { ProposedBotCard } from "./proposed-bot";

const args = {
  name: "Release Notes",
  title: "Weekly release notes for the pi repository",
  roleDescription:
    "Every Monday, read the trails published for earendil-works/pi in the past week and write release notes: group them by area, say what changed in plain words, and link each trail. Never invent a change that has no trail. If fewer than three trails exist, say so and stop.",
  skills: [],
};

const create = async () => ({
  agentId: "bot-1",
  name: "Release Notes",
  granted: [],
  failed: [],
});

const meta = {
  title: "Agents/ProposedBotCard",
  component: ProposedBotCard,
  args: { args, create, respond: async () => {} },
} satisfies Meta<typeof ProposedBotCard>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The card a person answers: nothing is made until Create it is pressed. */
export const WaitingOnYou: Story = {};

/** A Bot with this name is already on the roster. */
export const NameClash: Story = {
  args: { clashes: { title: "Release Notes", ownership: "yours" } },
};

/** The arguments are still streaming in. */
export const Writing: Story = {
  args: { respond: undefined, args: { name: "Release Notes" } },
};

/** After the person answered: the card shows the recorded answer instead of buttons. */
export const Answered: Story = {
  args: { result: "The person declined, so nothing was created." },
};

/** What the Bot wrote cannot be created, so the model is told what to fix. */
export const Unwritable: Story = {
  args: { args: { name: "", title: "", roleDescription: "" } },
};

/** The person adds to the instructions until they pass the limit: the count turns red and Create is off. */
export const EditedPastLimit: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const box = canvas.getByLabelText(/Its instructions/);
    await userEvent.click(box);
    await userEvent.type(box, " Extra rule.".repeat(80), { delay: 0 });
    await expect(
      canvas.getByRole("button", { name: "Create it" }),
    ).toBeDisabled();
  },
};
