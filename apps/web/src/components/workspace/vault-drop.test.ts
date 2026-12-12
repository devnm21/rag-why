import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { applyVaultDrag, dragCarriesFiles, dropzoneClassName } from "./vault-drop";

describe("dragCarriesFiles", () => {
  it("activates only when the transfer type list includes Files", () => {
    expect(dragCarriesFiles(undefined)).toBe(false);
    expect(dragCarriesFiles([])).toBe(false);
    expect(dragCarriesFiles(["text/plain"])).toBe(false);
    expect(dragCarriesFiles(["Files"])).toBe(true);
    const types = { 0: "text/plain", 1: "Files", length: 2 };
    expect(dragCarriesFiles(types)).toBe(true);
  });
});

describe("applyVaultDrag", () => {
  it("ignores a non-file drag and does not cancel the browser default", () => {
    expect(
      applyVaultDrag({
        kind: "over",
        phase: "idle",
        carriesFiles: false,
        leavingIntoChild: false,
        fileCount: 0,
      }),
    ).toEqual({ phase: "idle", preventDefault: false, dropped: false });
  });

  it("highlights a file drag and cancels navigation on dragover", () => {
    expect(
      applyVaultDrag({
        kind: "over",
        phase: "idle",
        carriesFiles: true,
        leavingIntoChild: false,
        fileCount: 1,
      }),
    ).toEqual({ phase: "active", preventDefault: true, dropped: false });
    expect(dropzoneClassName("active")).toBe("ws-field ws-dropzone ws-dropzone--active");
    expect(dropzoneClassName("idle")).toBe("ws-field ws-dropzone");
  });

  it("keeps the highlight while the pointer moves into a child", () => {
    expect(
      applyVaultDrag({
        kind: "leave",
        phase: "active",
        carriesFiles: true,
        leavingIntoChild: true,
        fileCount: 1,
      }).phase,
    ).toBe("active");
  });

  it("passes dropped files through and clears the highlight", () => {
    expect(
      applyVaultDrag({
        kind: "drop",
        phase: "active",
        carriesFiles: true,
        leavingIntoChild: false,
        fileCount: 2,
      }),
    ).toEqual({ phase: "idle", preventDefault: true, dropped: true });
  });

  it("still accepts a drop when the browser clears types but files remain", () => {
    expect(
      applyVaultDrag({
        kind: "drop",
        phase: "active",
        carriesFiles: false,
        leavingIntoChild: false,
        fileCount: 1,
      }),
    ).toEqual({ phase: "idle", preventDefault: true, dropped: true });
  });

  it("does not report a drop when the transfer has no files", () => {
    expect(
      applyVaultDrag({
        kind: "drop",
        phase: "idle",
        carriesFiles: false,
        leavingIntoChild: false,
        fileCount: 0,
      }),
    ).toEqual({ phase: "idle", preventDefault: false, dropped: false });
  });
});

describe("vault drop markup", () => {
  it("wires file-drag handlers and the token-styled active state", () => {
    const panel = readFileSync(new URL("./VaultPanel.tsx", import.meta.url), "utf8");
    const css = readFileSync(new URL("../../app/globals.css", import.meta.url), "utf8");
    expect(panel).toContain("onDragEnter");
    expect(panel).toContain("onDragOver");
    expect(panel).toContain("onDragLeave");
    expect(panel).toContain("onDrop");
    expect(panel).toContain("dragCarriesFiles(event.dataTransfer?.types)");
    expect(panel).toContain("event.preventDefault()");
    expect(panel).toContain("onFilesDropped(files)");
    expect(panel).toContain("Drop files here or upload");
    expect(panel).toContain("Upload documents");
    expect(css).toContain(
      ".ws-dropzone--active { background-color: var(--accent-citation-bg); border-color: var(--border-strong); }",
    );
    expect(css).toContain(".ws-recent-main {");
    expect(css).toContain("min-height: 40px; min-width: 40px;");
    expect(css).toContain(".ws-icon-button {");
    expect(css).toContain("min-width: 40px; min-height: 40px;");
    expect(css).toContain(
      ".ws-recent-title { display: block; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }",
    );
  });
});
