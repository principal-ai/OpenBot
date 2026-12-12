import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { OptionList } from "@/components/gallery/options";
import { ConversationProvider } from "@/lib/copilot/conversation";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const REPOS = {
  title: "Repositories I can answer about",
  options: [
    {
      title: "next.js",
      image: "https://github.com/vercel.png",
      detail: "The React framework",
      faces: ["https://github.com/timneutkens.png", "http://example.com/x.png"],
      message: "Show me a recent change in vercel/next.js",
    },
    { title: "getsentry/sentry", message: "Tell me about getsentry/sentry" },
  ],
};

test("picking an option sends its message as the person's next message", () => {
  const asked: string[] = [];
  const view = render(
    <ConversationProvider ask={(text) => asked.push(text)}>
      <OptionList {...REPOS} />
    </ConversationProvider>,
  );
  fireEvent.click(view.getByRole("button", { name: /next\.js/ }));
  expect(asked).toEqual(["Show me a recent change in vercel/next.js"]);
});

test("away from a conversation the options are rows, not buttons that do nothing", () => {
  const view = render(<OptionList {...REPOS} />);
  expect(view.queryAllByRole("button")).toHaveLength(0);
  expect(view.getByText("getsentry/sentry")).toBeDefined();
});

test("an option's picture is drawn only from an https address", () => {
  const view = render(
    <OptionList
      title="Repositories"
      options={[
        {
          title: "next.js",
          image: "https://github.com/vercel.png",
          message: "a",
        },
        { title: "sentry", image: "http://example.com/a.png", message: "b" },
      ]}
    />,
  );
  const pictures = [...view.container.querySelectorAll("img")];
  expect(pictures.map((picture) => picture.getAttribute("src"))).toEqual([
    "https://github.com/vercel.png",
  ]);
});

test("the people on an option are fanned beside it, from https addresses only", () => {
  const view = render(<OptionList {...REPOS} />);
  const sources = [...view.container.querySelectorAll("img")].map((picture) =>
    picture.getAttribute("src"),
  );
  expect(sources).toEqual([
    "https://github.com/vercel.png",
    "https://github.com/timneutkens.png",
  ]);
});
