import { describe, expect, it } from "vitest";
import { eligibleMarkerSpans } from "./markers";

function markers(text: string): number[] {
  return eligibleMarkerSpans(text).map((span) => span.marker);
}

describe("eligibleMarkerSpans", () => {
  it("finds plain markers in prose and tables", () => {
    expect(markers("Due in 30 days [1].")).toEqual([1]);
    expect(markers("| Total | [2] |")).toEqual([2]);
  });

  it("skips markers inside fenced code and inline code", () => {
    expect(markers("```\n[1]\n```\nAfter [2]")).toEqual([2]);
    expect(markers("Use `[1]` literally, but cite [2].")).toEqual([2]);
  });

  it("skips escaped brackets", () => {
    expect(markers("Literal \\[1\\] and real [2]")).toEqual([2]);
  });

  it("skips a marker that is a complete link label or destination", () => {
    expect(markers("See [[1]](https://example.test) and [3].")).toEqual([3]);
    expect(markers("See [the note](https://example.test/[4]) and [5].")).toEqual([5]);
  });

  it("skips image alt text", () => {
    expect(markers("![chart [6]](chart.png) and [7]")).toEqual([7]);
  });

  it("skips reference-style lines", () => {
    expect(markers("[1]: https://example.test\nText [2]")).toEqual([2]);
  });

  it("bounds markers to 1..8", () => {
    expect(markers("[0] [9] [8]")).toEqual([8]);
  });
});
