import type { CitationSnapshot, ConversationDetail } from "@rag/shared";
import { describe, expect, it } from "vitest";
import {
  applyInspectorHistoryWrite,
  buildInspectorHistoryRecord,
  classifyInspectorPopstate,
  embedInspectorHistory,
  INSPECTOR_HISTORY_KEY,
  parseInspectorHistoryState,
  resolveInspectorIdentity,
  stripInspectorHistoryState,
  type InspectorHistoryLike,
  type InspectorHistoryRecord,
} from "./inspectorHistory";

const CONVERSATION_ID = "00000000-0000-4000-8000-0000000000c1";
const OTHER_CONVERSATION_ID = "00000000-0000-4000-8000-0000000000c2";
const TURN_KEY = "00000000-0000-4000-8000-0000000000a1";
const OPPOSING_TURN_KEY = "00000000-0000-4000-8000-0000000000a2";
const URL = `/workspace?conversation=${CONVERSATION_ID}`;

function record(overrides: Partial<InspectorHistoryRecord> = {}): InspectorHistoryRecord {
  return {
    conversationId: CONVERSATION_ID,
    clientTurnKey: TURN_KEY,
    marker: 1,
    generation: 0,
    ...overrides,
  };
}

function historyState(overrides: Partial<InspectorHistoryRecord> = {}) {
  return { [INSPECTOR_HISTORY_KEY]: record(overrides) };
}

class FakeHistory implements InspectorHistoryLike {
  state: unknown = null;
  pushes: unknown[] = [];
  replaces: unknown[] = [];

  pushState(data: unknown): void {
    this.state = data;
    this.pushes.push(data);
  }

  replaceState(data: unknown): void {
    this.state = data;
    this.replaces.push(data);
  }
}

function detail(overrides: Partial<ConversationDetail> = {}): ConversationDetail {
  const citation = (marker: number): CitationSnapshot => ({
    sourceDeleted: false,
    marker,
    documentId: "00000000-0000-4000-8000-00000000000a",
    versionId: "00000000-0000-4000-8000-000000000011",
    versionNumber: 1,
    filename: "alpha.pdf",
    title: "Alpha",
    location: { kind: "pdf" as const, pageStart: 3, pageEnd: 3 },
    extractionSource: "verbatim" as const,
    verbatimQuote: "secret quote",
  });
  return {
    id: CONVERSATION_ID,
    title: "Chat",
    createdAt: "2026-12-12T00:00:00.000Z",
    updatedAt: "2026-12-12T00:00:00.000Z",
    turns: [
      {
        clientTurnKey: TURN_KEY,
        attemptId: "00000000-0000-4000-8000-0000000000b1",
        status: "answered",
        question: "First?",
        answer: { content: "Answer [1].", answerStatus: "answered", citations: [citation(1)] },
      },
      {
        clientTurnKey: OPPOSING_TURN_KEY,
        attemptId: "00000000-0000-4000-8000-0000000000b2",
        status: "conflict_flagged",
        question: "Second?",
        answer: {
          content: "Answer [2].",
          answerStatus: "conflict_flagged",
          citations: [citation(2)],
        },
      },
    ],
    ...overrides,
  };
}

describe("parseInspectorHistoryState", () => {
  it("accepts an ids-only record", () => {
    const parsed = parseInspectorHistoryState(
      historyState({ opposingClientTurnKey: OPPOSING_TURN_KEY, opposingMarker: 2, selectedMarker: 2 }),
    );
    expect(parsed).toEqual(
      record({ opposingClientTurnKey: OPPOSING_TURN_KEY, opposingMarker: 2, selectedMarker: 2 }),
    );
  });

  it("rejects quote, filename, scope, draft, and any unknown key", () => {
    for (const key of ["verbatimQuote", "filename", "scope", "draft", "email", "page"]) {
      expect(parseInspectorHistoryState({ [INSPECTOR_HISTORY_KEY]: { ...record(), [key]: "secret" } })).toBeNull();
    }
  });

  it("rejects ordinary router state and malformed ids", () => {
    expect(parseInspectorHistoryState(null)).toBeNull();
    expect(parseInspectorHistoryState({ __nextRouterStateTree: "{}" })).toBeNull();
    expect(parseInspectorHistoryState(record())).toBeNull();
    expect(parseInspectorHistoryState(historyState({ marker: 9 }))).toBeNull();
    expect(parseInspectorHistoryState(historyState({ clientTurnKey: "not-a-uuid" }))).toBeNull();
    expect(parseInspectorHistoryState(historyState({ opposingMarker: 2 }))).toBeNull();
  });

  it("reads a nested payload and ignores sibling router keys", () => {
    const next = record();
    expect(
      parseInspectorHistoryState({ __NA: true, [INSPECTOR_HISTORY_KEY]: next }),
    ).toEqual(next);
    expect(
      parseInspectorHistoryState({
        __NA: true,
        [INSPECTOR_HISTORY_KEY]: { ...next, verbatimQuote: "secret" },
      }),
    ).toBeNull();
  });
});

describe("history writes", () => {
  it("opening pushes once and the same record is a no-op", () => {
    const history = new FakeHistory();
    const next = buildInspectorHistoryRecord({
      conversationId: CONVERSATION_ID,
      selection: { clientTurnKey: TURN_KEY, marker: 1, selectedMarker: 1 },
      generation: 0,
    });
    expect(applyInspectorHistoryWrite(history, next, URL)).toBe("push");
    expect(applyInspectorHistoryWrite(history, next, URL)).toBe("none");
    expect(history.pushes).toHaveLength(1);
    expect(history.replaces).toHaveLength(0);
  });

  it("a selectedMarker change replaces instead of pushing", () => {
    const history = new FakeHistory();
    const first = record({
      opposingClientTurnKey: OPPOSING_TURN_KEY,
      opposingMarker: 2,
      selectedMarker: 1,
    });
    applyInspectorHistoryWrite(history, first, URL);
    const second = { ...first, selectedMarker: 2 };
    expect(applyInspectorHistoryWrite(history, second, URL)).toBe("replace");
    expect(history.pushes).toHaveLength(1);
    expect(history.replaces).toEqual([{ [INSPECTOR_HISTORY_KEY]: second }]);
  });

  it("keeps unrelated history.state keys when writing and stripping", () => {
    const history = new FakeHistory();
    history.state = { __NA: true, __scroll: 40 };
    const next = record();
    expect(applyInspectorHistoryWrite(history, next, URL)).toBe("push");
    expect(history.state).toEqual({
      __NA: true,
      __scroll: 40,
      [INSPECTOR_HISTORY_KEY]: next,
    });
    expect(stripInspectorHistoryState(history, URL)).toBe(true);
    expect(history.state).toEqual({ __NA: true, __scroll: 40 });
    expect(embedInspectorHistory(historyState(), null)).toBeNull();
  });

  it("builds a record without undefined optional keys", () => {
    const built = buildInspectorHistoryRecord({
      conversationId: CONVERSATION_ID,
      selection: { clientTurnKey: TURN_KEY, marker: 3 },
      generation: 4,
    });
    expect(Object.keys(built).sort()).toEqual([
      "clientTurnKey",
      "conversationId",
      "generation",
      "marker",
    ]);
  });

  it("strips only our own current entry", () => {
    const history = new FakeHistory();
    history.state = { unrelated: true };
    expect(stripInspectorHistoryState(history, URL)).toBe(false);
    history.state = historyState();
    expect(stripInspectorHistoryState(history, URL)).toBe(true);
    expect(history.state).toBeNull();
  });
});

describe("resolveInspectorIdentity", () => {
  it("resolves a single citation and an opposing pair", () => {
    expect(resolveInspectorIdentity(record(), detail())).toEqual({
      clientTurnKey: TURN_KEY,
      marker: 1,
      selectedMarker: 1,
    });
    expect(
      resolveInspectorIdentity(
        record({
          opposingClientTurnKey: OPPOSING_TURN_KEY,
          opposingMarker: 2,
          selectedMarker: 2,
        }),
        detail(),
      ),
    ).toEqual({
      clientTurnKey: TURN_KEY,
      marker: 1,
      opposingClientTurnKey: OPPOSING_TURN_KEY,
      opposingMarker: 2,
      selectedMarker: 2,
    });
  });

  it("fails when the conversation, turn, marker, opposing side, or selection is gone", () => {
    expect(resolveInspectorIdentity(record(), detail({ id: OTHER_CONVERSATION_ID }))).toBeNull();
    expect(resolveInspectorIdentity(record({ marker: 7 }), detail())).toBeNull();
    expect(
      resolveInspectorIdentity(
        record({ opposingClientTurnKey: OPPOSING_TURN_KEY, opposingMarker: 5 }),
        detail(),
      ),
    ).toBeNull();
    expect(resolveInspectorIdentity(record({ selectedMarker: 4 }), detail())).toBeNull();
  });
});

describe("classifyInspectorPopstate", () => {
  const closed = {
    generation: 0,
    conversationId: CONVERSATION_ID,
    currentRecord: null,
    suppressNextPopstate: false,
  };

  it("a current-generation record reopens; a generation mismatch strips instead", () => {
    expect(classifyInspectorPopstate(historyState(), closed)).toEqual({
      kind: "reopen",
      record: record(),
    });
    expect(classifyInspectorPopstate(historyState({ generation: 3 }), closed)).toEqual({
      kind: "strip",
    });
    expect(
      classifyInspectorPopstate(historyState({ conversationId: OTHER_CONVERSATION_ID }), closed),
    ).toEqual({ kind: "strip" });
  });

  it("Back off our entry closes only while open; our own back() pop is ignored", () => {
    const open = { ...closed, currentRecord: record() };
    expect(classifyInspectorPopstate(null, open)).toEqual({ kind: "close" });
    expect(classifyInspectorPopstate(null, closed)).toEqual({ kind: "ordinary" });
    expect(classifyInspectorPopstate(null, { ...closed, suppressNextPopstate: true })).toEqual({
      kind: "ignore",
    });
    expect(classifyInspectorPopstate(historyState(), open)).toEqual({ kind: "ignore" });
  });
});
