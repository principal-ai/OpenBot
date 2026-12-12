import { z } from "zod";
import { useConversation } from "@/lib/copilot/conversation";
import type { GalleryComponent } from "@/lib/copilot/gallery-registry";
import { Badge, GalleryFrame } from "./frame";
import { byPosition } from "./positions";

export const OptionListProps = z.object({
  title: z.string().describe("What the person is choosing between"),
  caption: z
    .string()
    .optional()
    .describe("One line under the title, when the title needs it"),
  options: z
    .array(
      z.object({
        title: z
          .string()
          .describe(
            "The name of this option. For a repository with a picture, the repository's name without its owner",
          ),
        image: z
          .string()
          .optional()
          .describe(
            "An https address of a small square picture shown before the name, e.g. a repository owner's avatar at https://github.com/OWNER.png. Only one you know exists",
          ),
        detail: z
          .string()
          .optional()
          .describe("One short line saying what it is"),
        badge: z
          .string()
          .optional()
          .describe("A few characters beside the name, e.g. a count"),
        faces: z
          .array(z.string())
          .max(5)
          .optional()
          .describe(
            "Https addresses of up to five small pictures of people, fanned at the end of the row, e.g. the avatars of a repository's recent contributors at https://github.com/LOGIN.png, most recent first. Only people you have read; never guess a login",
          ),
        message: z
          .string()
          .describe(
            "What is sent as the person's next message when they pick this option, written as they would ask it",
          ),
      }),
    )
    .min(1)
    .max(30)
    .describe("The options, most useful first"),
});

type OptionListArgs = z.infer<typeof OptionListProps>;

/**
 * A list the person picks from. Picking an option sends its message as their own next message, so
 * nothing waits on the list: it can be ignored, and a later reply can offer another.
 *
 * Drawn away from a conversation (the Components gallery, a preview) there is nowhere to send a
 * message, and the options are shown as plain rows.
 */
export function OptionList({
  title,
  caption,
  options: given,
}: Partial<OptionListArgs>) {
  const ask = useConversation()?.ask;
  const options = given ?? [];
  return (
    <GalleryFrame caption={caption} title={title}>
      <ul className="-mx-2 space-y-0.5">
        {byPosition(options).map(({ item: option, key }) => {
          const faces = (option.faces ?? []).filter((face) =>
            face.startsWith("https://"),
          );
          const row = (
            <>
              {/* Only https: the address is the model's, and nothing else is worth fetching. */}
              {option.image?.startsWith("https://") ? (
                <img
                  alt=""
                  className="size-7 shrink-0 rounded-md bg-foreground/5"
                  loading="lazy"
                  referrerPolicy="no-referrer"
                  src={option.image}
                />
              ) : null}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">
                  {option.title}
                </span>
                {option.detail ? (
                  <span className="block text-xs text-muted-foreground">
                    {option.detail}
                  </span>
                ) : null}
              </span>
              {option.badge ? <Badge>{option.badge}</Badge> : null}
              {faces.length > 0 ? (
                <span className="flex shrink-0 -space-x-2">
                  {faces.map((face, at) => (
                    <img
                      alt=""
                      className="size-6 rounded-full bg-muted ring-2 ring-card"
                      // Keyed by position: the same person can be listed twice.
                      // biome-ignore lint/suspicious/noArrayIndexKey: see above
                      key={at}
                      loading="lazy"
                      referrerPolicy="no-referrer"
                      src={face}
                    />
                  ))}
                </span>
              ) : null}
            </>
          );
          return (
            // Keyed by position: a name is still being typed while the list draws.
            <li key={key}>
              {ask && option.message ? (
                <button
                  className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-foreground/5 focus-visible:bg-foreground/5 focus-visible:outline-none"
                  onClick={() => ask(option.message)}
                  type="button"
                >
                  {row}
                </button>
              ) : (
                <div className="flex items-center gap-3 px-2 py-2">{row}</div>
              )}
            </li>
          );
        })}
      </ul>
    </GalleryFrame>
  );
}

export const GALLERY: GalleryComponent[] = [
  {
    name: "showOptions",
    title: "Option list",
    kind: "card",
    summary:
      "Shows a short list to pick from, and asks about the one you pick.",
    description:
      "Show a short list of things the person can pick from next, such as repositories, pull requests or follow-up questions. Each option has a name, an optional small picture, an optional line of detail, an optional short badge and an optional fan of people's pictures, and picking one sends its message as the person's next message. Use when the natural next step is choosing one of several named things: say one sentence in your reply and let the list carry the rest, without repeating the options in text. Not for a decision you are waiting on, and not for findings or ordinary points, which belong in Markdown. Show only things you have; do not invent options.",
    parameters: OptionListProps,
    Component: OptionList as GalleryComponent["Component"],
    preview: {
      title: "Repositories I can answer about",
      options: [
        {
          title: "next.js",
          image: "https://github.com/vercel.png",
          detail: "The React framework",
          faces: [
            "https://github.com/timneutkens.png",
            "https://github.com/ijjk.png",
            "https://github.com/sokra.png",
          ],
          message: "Show me a recent change in vercel/next.js",
        },
        {
          title: "sentry",
          image: "https://github.com/getsentry.png",
          detail: "Error tracking and performance monitoring",
          faces: [
            "https://github.com/mitsuhiko.png",
            "https://github.com/dcramer.png",
          ],
          message: "Show me a recent change in getsentry/sentry",
        },
        {
          title: "core",
          image: "https://github.com/home-assistant.png",
          detail: "Home automation",
          faces: [
            "https://github.com/balloob.png",
            "https://github.com/frenck.png",
            "https://github.com/bdraco.png",
          ],
          message: "Show me a recent change in home-assistant/core",
        },
      ],
    },
    confirmation:
      "The options are now on screen for the person. Picking one sends its message as their next message.",
  },
];
