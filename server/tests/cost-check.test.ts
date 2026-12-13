import { describe, expect, test } from "bun:test";
import { diagnose, dollars } from "../scripts/cost-check";

describe("cost check", () => {
  test("charges cached tokens at the cached rate and only the rest at the input rate", () => {
    // 1M input of which 900k cached, 100k output: 100k x $0.12 + 900k x $0.0024 + 100k x $0.48, per million.
    expect(
      dollars({ input: 1_000_000, cached: 900_000, output: 100_000 }),
    ).toBeCloseTo(0.012 + 0.00216 + 0.048, 6);
  });

  const ours = {
    input: 18_499_788,
    cached: 17_566_592,
    output: 324_042,
    cost: 0.31,
  };

  test("matching tokens and dollars say the figures can be trusted", () => {
    expect(
      diagnose(ours, {
        input: 18_500_000,
        cached: 17_560_000,
        output: 324_000,
        cost: 0.312,
      }).join(" "),
    ).toContain("can be trusted");
  });

  test("matching tokens with different dollars point at a rate", () => {
    const notes = diagnose(ours, {
      input: 18_499_788,
      cached: 17_566_592,
      output: 324_042,
      cost: 0.62,
    });
    expect(notes.join(" ")).toContain("A rate is wrong");
  });

  test("tokens that differ point at unrecorded calls or another way of counting", () => {
    const notes = diagnose(ours, {
      input: 25_000_000,
      cached: 17_566_592,
      output: 324_042,
      cost: 0.31,
    });
    expect(notes.join(" ")).toContain("Tokens differ");
    expect(notes.join(" ")).toContain("cached input is counted");
  });

  test("with nothing from the provider it says what to pass", () => {
    expect(diagnose(ours, {})[0]).toContain("Pass --zen-cost");
  });
});
