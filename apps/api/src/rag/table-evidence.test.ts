import { describe, expect, it } from "vitest";
import { decodeCsvFields } from "../ingest/formats/csv-parse.js";
import type { EvidenceCandidate } from "./evidence-gate.js";
import { releaseAnswerDraft } from "./evidence-gate.js";
import { renderScopedEvidencePrompt } from "./evidence-prompt.js";
import {
  authenticCsvHeader,
  parsePipeTable,
  resolveSourceTable,
  type EvidenceHeaderSource,
} from "./table-evidence.js";

const DOC = "11111111-1111-4111-8111-111111111111";
const VER = "22222222-2222-4222-8222-222222222222";
const OTHER_VER = "33333333-3333-4333-8333-333333333333";

function cand(partial: Partial<EvidenceCandidate> & Pick<EvidenceCandidate, "sourceExcerpt" | "location">): EvidenceCandidate {
  return {
    marker: 1,
    chunkId: "chunk-1",
    documentId: DOC,
    versionId: VER,
    versionNumber: 1,
    filename: "data.csv",
    title: "Data",
    extractionSource: "verbatim",
    retrievalText: partial.retrievalText ?? partial.sourceExcerpt,
    ...partial,
  };
}

describe("decodeCsvFields", () => {
  it("parses quoted commas and multiline cells", () => {
    expect(decodeCsvFields('"a,b",c')).toEqual(["a,b", "c"]);
    expect(decodeCsvFields('"line1\nline2",x')).toEqual(["line1\nline2", "x"]);
    expect(decodeCsvFields('"say ""hi""",z')).toEqual(['say "hi"', "z"]);
  });
});

describe("parsePipeTable", () => {
  it("requires a real delimiter row and equal column counts", () => {
    expect(parsePipeTable("| A | B |\n| 1 | 2 |")).toBeNull();
    const valid = parsePipeTable("| A | B |\n| --- | --- |\n| 1 | 2 |");
    expect(valid?.headers).toEqual(["A", "B"]);
    expect(valid?.rows[0]).toEqual(["1", "2"]);
  });

  it("does not split on escaped pipes", () => {
    const table = parsePipeTable("| Key | Val |\n| --- | --- |\n| a\\|b | 9 |");
    expect(table?.rows[0]).toEqual(["a|b", "9"]);
  });
});

describe("resolveSourceTable", () => {
  it("treats csv rowStart > 1 as body-only without local header", () => {
    const body = cand({
      sourceExcerpt: "ZXQ4419,approved",
      location: { kind: "csv", rowStart: 3, rowEnd: 3 },
      retrievalText: "Columns: id,status\nZXQ4419,approved",
    });
    expect(resolveSourceTable(body)).toBeNull();
  });

  it("does not treat Columns: prefix in retrievalText as a header", () => {
    expect(authenticCsvHeader("id,status", { kind: "csv", rowStart: 2, rowEnd: 2 })).toBeNull();
  });

  it("uses continuation header from same document and version", () => {
    const headerSource: EvidenceHeaderSource = {
      documentId: DOC,
      versionId: VER,
      location: { kind: "csv", rowStart: 1, rowEnd: 1 },
      sourceExcerpt: "id,status",
    };
    const body = cand({
      sourceExcerpt: "ZXQ4419,approved",
      location: { kind: "csv", rowStart: 3, rowEnd: 3 },
      retrievalText: "Columns: id,status\nZXQ4419,approved",
    });
    const table = resolveSourceTable(body, [headerSource]);
    expect(table?.headers).toEqual(["id", "status"]);
    expect(table?.rows[0]).toEqual(["ZXQ4419", "approved"]);
  });

  it("abstains when continuation headers conflict", () => {
    const peers: EvidenceHeaderSource[] = [
      {
        documentId: DOC,
        versionId: VER,
        location: { kind: "csv", rowStart: 1, rowEnd: 1 },
        sourceExcerpt: "id,status",
      },
      {
        documentId: DOC,
        versionId: VER,
        location: { kind: "csv", rowStart: 1, rowEnd: 1 },
        sourceExcerpt: "other,cols",
      },
    ];
    const body = cand({
      sourceExcerpt: "ZXQ4419,approved",
      location: { kind: "csv", rowStart: 3, rowEnd: 3 },
      retrievalText: "Columns: id,status\nZXQ4419,approved",
    });
    expect(resolveSourceTable(body, peers)).toBeNull();
  });

  it("ignores header from another version", () => {
    const foreign: EvidenceHeaderSource = {
      documentId: DOC,
      versionId: OTHER_VER,
      location: { kind: "csv", rowStart: 1, rowEnd: 1 },
      sourceExcerpt: "id,status",
    };
    const body = cand({
      sourceExcerpt: "ZXQ4419,approved",
      location: { kind: "csv", rowStart: 3, rowEnd: 3 },
      retrievalText: "Columns: id,status\nZXQ4419,approved",
    });
    expect(resolveSourceTable(body, [foreign])).toBeNull();
  });
});

describe("releaseAnswerDraft continuation", () => {
  it("quotes only the body excerpt for continuation row tables", () => {
    const excerpt = "ZXQ4419,approved";
    const candidates = [
      cand({
        sourceExcerpt: excerpt,
        location: { kind: "csv", rowStart: 3, rowEnd: 3 },
        retrievalText: "Columns: id,status\nZXQ4419,approved",
      }),
    ];
    const headerSources: EvidenceHeaderSource[] = [
      {
        documentId: DOC,
        versionId: VER,
        location: { kind: "csv", rowStart: 1, rowEnd: 1 },
        sourceExcerpt: "id,status",
      },
    ];
    const draft = `STATUS: ANSWERED\n\n| id | status |\n| --- | --- |\n| ZXQ4419 | approved [1] |`;
    const out = releaseAnswerDraft(draft, candidates, { headerSources });
    expect(out.status).toBe("answered");
    expect(out.citations[0]?.verbatimQuote).toBe(excerpt);
    expect(out.citations[0]?.location).toEqual({ kind: "csv", rowStart: 3, rowEnd: 3 });
  });

  it("keeps a packed quoted multiline cell on the body row", () => {
    const excerpt = '"id","note"\n"1","line1\nline2"';
    const table = resolveSourceTable(
      cand({
        sourceExcerpt: excerpt,
        location: { kind: "csv", rowStart: 1, rowEnd: 2 },
        retrievalText: excerpt,
      }),
    );
    expect(table?.headers).toEqual(["id", "note"]);
    expect(table?.rows).toEqual([["1", "line1\nline2"]]);
  });

  it("cites a continuation row on its own page without quoting the header", () => {
    const bodyExcerpt = "| ZXQ4419 | approved |";
    const headerSources: EvidenceHeaderSource[] = [
      {
        documentId: DOC,
        versionId: VER,
        location: { kind: "pdf", pageStart: 6, pageEnd: 6 },
        sourceExcerpt: "| Fee | Status |\n| --- | --- |\n| Setup | open |",
      },
    ];
    const body = cand({
      filename: "policy.pdf",
      sourceExcerpt: bodyExcerpt,
      location: { kind: "pdf", pageStart: 7, pageEnd: 7 },
      retrievalText: `| Fee | Status |\n| --- | --- |\n${bodyExcerpt}`,
    });
    const table = resolveSourceTable(body, headerSources);
    expect(table?.headers).toEqual(["Fee", "Status"]);
    expect(table?.rows[0]).toEqual(["ZXQ4419", "approved"]);
    const draft = `STATUS: ANSWERED\n\n| Fee | Status |\n| --- | --- |\n| ZXQ4419 | approved [1] |`;
    const out = releaseAnswerDraft(draft, [body], { headerSources });
    expect(out.status).toBe("answered");
    expect(out.citations[0]?.verbatimQuote).toBe(bodyExcerpt);
    expect(out.citations[0]?.location).toEqual({ kind: "pdf", pageStart: 7, pageEnd: 7 });
    const prompt = renderScopedEvidencePrompt(
      [
        body,
        cand({
          marker: 2,
          chunkId: "chunk-old",
          versionId: OTHER_VER,
          sourceExcerpt: "superseded page text",
          location: { kind: "pdf", pageStart: 7, pageEnd: 7 },
        }),
      ],
      new Map([[DOC, VER]]),
    );
    expect(prompt).toContain(bodyExcerpt);
    expect(prompt).not.toContain("superseded page text");
    expect(prompt).not.toContain("Setup");
  });

  it("abstains when the echoed header does not match the adjacent source", () => {
    const headerSources: EvidenceHeaderSource[] = [
      {
        documentId: DOC,
        versionId: VER,
        location: { kind: "csv", rowStart: 1, rowEnd: 1 },
        sourceExcerpt: "id,status",
      },
    ];
    const body = cand({
      sourceExcerpt: "ZXQ4419,approved",
      location: { kind: "csv", rowStart: 3, rowEnd: 3 },
      retrievalText: "Columns: name,amount\nZXQ4419,approved",
    });
    expect(resolveSourceTable(body, headerSources)).toBeNull();
    const draft = `STATUS: ANSWERED\n\n| name | amount |\n| --- | --- |\n| ZXQ4419 | approved [1] |`;
    expect(releaseAnswerDraft(draft, [body], { headerSources }).status).toBe("abstained");
  });

  it("abstains on a pipe body with no delimiter and no adjacent header", () => {
    const body = cand({
      filename: "policy.pdf",
      sourceExcerpt: "| ZXQ4419 | approved |",
      location: { kind: "pdf", pageStart: 7, pageEnd: 7 },
      retrievalText: "| ZXQ4419 | approved |",
    });
    expect(resolveSourceTable(body)).toBeNull();
  });

  it("abstains on quoted-comma csv evidence without header", () => {
    const excerpt = '"Fee, USD",12';
    const candidates = [
      cand({
        sourceExcerpt: excerpt,
        location: { kind: "csv", rowStart: 2, rowEnd: 2 },
        retrievalText: `Columns: name,amount\n${excerpt}`,
      }),
    ];
    const draft = `STATUS: ANSWERED\n\n| name | amount |\n| --- | --- |\n| Fee, USD | 12 [1] |`;
    expect(releaseAnswerDraft(draft, candidates).status).toBe("abstained");
  });
});