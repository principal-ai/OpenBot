import type { Meta, StoryObj } from "@storybook/react-vite";
import { BotLookProvider } from "@/components/agents/bot-look";
import { BotFace } from "@/components/agents/bot-face";
import { ChannelAvatar } from "@/components/channels/avatar";

const BOTS = [
  ["knowledge", "Knowledge"],
  ["risk-analyst", "Risk Analyst"],
  ["expense-review", "Expense Review"],
  ["release-notes", "Release Notes"],
  ["support-triage", "Support Triage"],
  ["onboarding", "Onboarding"],
  ["data-steward", "Data Steward"],
  ["scheduler", "Scheduler"],
] as const;

const STATES = ["idle", "working", "waiting"] as const;

function Sheet() {
  return (
    <BotLookProvider value="orb">
      <div className="flex w-[880px] flex-col gap-8 bg-background p-8 text-foreground">
        <section className="flex flex-col gap-3">
          <h2 className="font-semibold text-sm">Conversation intro, 96px</h2>
          <div className="flex gap-6">
            {STATES.map((state) => (
              <div className="flex flex-col items-center gap-2" key={state}>
                <BotFace
                  name="Knowledge"
                  seed="knowledge"
                  size={96}
                  state={state}
                />
                <span className="text-muted-foreground text-sm">{state}</span>
              </div>
            ))}
            <BotFace name="Risk Analyst" seed="risk-analyst" size={96} />
            <BotFace name="Scheduler" seed="scheduler" size={96} />
            <BotFace name="Expense Review" seed="expense-review" size={96} />
          </div>
        </section>

        <section className="flex flex-col gap-3">
          <h2 className="font-semibold text-sm">Every colour, 40px</h2>
          <div className="flex gap-4">
            {BOTS.map(([seed, name]) => (
              <BotFace key={seed} name={name} seed={seed} size={40} />
            ))}
          </div>
        </section>

        <section className="flex flex-col gap-3">
          <h2 className="font-semibold text-sm">Sidebar rows, 32px</h2>
          <div className="flex w-72 flex-col gap-1 rounded-lg bg-sidebar p-2">
            {BOTS.slice(0, 4).map(([seed, name], i) => (
              <div
                className="flex items-center gap-3 rounded-md p-2"
                key={seed}
              >
                <ChannelAvatar
                  participantIds={i === 3 ? [seed, "knowledge"] : [seed]}
                  typing={i === 1}
                />
                <span className="text-sm">
                  {i === 3 ? "Release Notes, Knowledge" : name}
                </span>
              </div>
            ))}
          </div>
        </section>

        <section className="flex flex-col gap-3">
          <h2 className="font-semibold text-sm">
            Notices and boards, 20px and 22px
          </h2>
          <div className="flex items-center gap-3">
            {BOTS.map(([seed, name]) => (
              <BotFace key={seed} name={name} seed={seed} size={20} />
            ))}
            {BOTS.slice(0, 3).map(([seed, name]) => (
              <BotFace
                key={seed}
                name={name}
                seed={seed}
                size={22}
                state="working"
              />
            ))}
          </div>
        </section>
      </div>
    </BotLookProvider>
  );
}

const meta = {
  title: "Bots/Face",
  component: Sheet,
} satisfies Meta<typeof Sheet>;

export default meta;

export const Faces: StoryObj<typeof meta> = {};
