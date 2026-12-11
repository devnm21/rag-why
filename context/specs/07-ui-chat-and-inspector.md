# Unit 07 · Streaming chat and Source Inspector

`context/ui-context.md` (Interaction Contracts) governs copy and tokens. Penpot page `12` boards `12H`, `12J`, and `12K` are the inspector reference. Handoff annotations on those boards are not product copy. PDF locations in `CitationSnapshot` have page numbers only; section headings in the mockups are not a schema field.

Unit 07 is not complete. This spec records the presenter slice that exists, and the wiring that is still unbuilt.

## This slice

Shipped under `apps/web` only, and not mounted from any route:

- `SourceInspector` renders one citation, or an explicit opposing pair.
- Pure helpers format location and version, build the exact-version file URL, decide tombstone versus unavailable versus excerpt, and match a verbatim quote to pdf.js text items.
- `PdfViewer` is a client-only lazy pdf.js 4.10.38 viewer. It is loaded with `next/dynamic(..., { ssr: false })` and is not re-exported from the inspector barrel.

Not in this slice, and not accepted: streaming chat, citation pills, abstain/conflict answer chrome, workspace mounting, focus restoration, scroll restoration, a demo route, or a browser pass.

## Boundary

Edit only:

- `apps/web/src/components/inspector/**`
- `apps/web/src/lib/inspector/**`
- inspector classes in `apps/web/src/app/globals.css`
- `apps/web/package.json` and `pnpm-lock.yaml` for the pinned `pdfjs-dist`
- this spec and `context/progress-tracker.md`

Do not edit `packages/shared`, `apps/api`, the workspace shell, `OverlayDialog`, auth screens, or `apps/web/src/app/**`. Do not add `apps/web/src/app/api/**`. Vitest stays on `environment: "node"`.

`pdfjs-dist` is exactly `4.10.38`, the same pin as `apps/api`. `react-pdf` 9.2.1 depends on pdfjs 4.8.69 and react-pdf 11 depends on pdfjs 6.x, so neither is used.

## Export interface

From `apps/web/src/components/inspector/index.ts`:

```ts
export type InspectorSource = {
  citation: CitationSnapshot;
  /** Authoritative. Omitted or blank means the badge is `vN` only. */
  currencyLabel?: string;
};

export type SourceInspectorProps = {
  source: InspectorSource;
  /** Present only when the parent already chose this opposing pair. */
  opposingSource?: InspectorSource;
  /** Required to open the viewer when `opposingSource` is set. */
  selectedVersionId?: string;
  onSelectSource?: (versionId: string) => void;
  /** Fired once for an HTTP 404 on that exact version. Parent revalidates. */
  onExactSourceMissing?: (versionId: string) => void;
  onClose?: () => void;
};

export function SourceInspector(props: SourceInspectorProps): JSX.Element;
export function exactVersionFileUrl(documentId: string, versionId: string): string;
export function openSourceUrl(documentId: string, versionId: string, location: SourceLocation): string;
export function formatSourceLocation(location: SourceLocation): string;
export function formatVersionLabel(versionNumber: number, currencyLabel?: string): string;
export function normalizeForMatch(text: string): string;
export function matchQuoteInTextLayer(quote: string, items: readonly TextLayerItem[], options?: MatchQuoteOptions): QuoteBounds[];
export function getCitationHighlightBounds(citation: { location: SourceLocation; extractionSource: ExtractionSource; verbatimQuote?: string }, items: readonly TextLayerItem[]): QuoteBounds[];
export function deriveInspectorView(citation: CitationSnapshot, options?: { currencyLabel?: string; missingVersionId?: string | null }): InspectorSourceView;
export function classifyPdfLoadError(error: unknown): "exact-missing" | "preview-unavailable";
export function startLoad(state: InspectorLoadState, versionId: string): InspectorLoadState;
export function completeLoad(state: InspectorLoadState, versionId: string, generation: number, outcome: "ready" | "preview-unavailable" | "exact-missing"): InspectorLoadState;
export function isCurrentLoad(state: InspectorLoadState, versionId: string, generation: number): boolean;
```

`formatVersionLabel(2, "Active")` is `v2 Active`. `formatVersionLabel(2)` is `v2`.

`formatSourceLocation` never appends a document page count:

- PDF `p. 14` or `pp. 6–7`
- Markdown `{heading} · lines 112–118`, `{heading} · line 112`, or the line wording alone
- Text uses the same line wording
- CSV `row 128` or `rows 3–5`

The viewer readout `page {current} of {numPages}` comes from pdf.js and stays separate from that string.

## Presenter behavior

- One `source` renders filename, version, location, the excerpt, and Open source. A PDF also gets one viewer.
- `opposingSource` renders the heading `Inspect both sources`, two cards, and one viewer. Each card calls `onSelectSource(versionId)`. The viewer opens only when `selectedVersionId` equals one of those two version ids. The component does not treat an array of citations as a conflict.
- `verbatimQuote` keeps its line breaks (`white-space: pre-wrap`). `verbatim` is labelled `Verbatim excerpt`. `vision_extracted` is labelled `Extracted text`.
- `sourceDeleted` shows filename, version, optional currency, location, and `Source deleted`. It shows no excerpt, viewer, page controls, or Open source.
- An exact-version HTTP `404` latches that `versionId` as unavailable, hides the excerpt and Open source, and calls `onExactSourceMissing` once. pdfjs-dist 4.10.38 maps that `404` to `MissingPDFException` (name `MissingPDFException`, no `status` property; errors crossing the worker boundary are restored by name), so detection is by that name, with a raw `status === 404` fallback. The copy is `This exact source version is unavailable.` It is not `Source deleted`. A 404 for another version does not clear the selected source. The presenter does not confirm deletion.
- Any other load or render failure leaves the excerpt in place and shows `Preview unavailable` with `The PDF preview couldn't load. The excerpt above is the verified evidence for this citation.`
- Markdown, text, and CSV show the excerpt and Open source only. They do not fetch the file.
- Optional `onClose` shows `Back to answer`. This slice does not trap focus or restore scroll.
- The panel is `width: 100%` until a later shell adds `inspector-panel--pane` (440–520px, viewport ≥1280), `inspector-panel--drawer` (768–1279), or `inspector-panel--sheet` (<768). Targets are at least 40px. Loading, preview failure, and exact-source unavailable use `aria-live="polite"`.

## File URL and PDF viewer

`exactVersionFileUrl` is `/api/documents/${encodeURIComponent(documentId)}/versions/${encodeURIComponent(versionId)}/file`. Open source uses that URL. PDF adds `#page=${pageStart}` only. There is no active-file URL, no SAS URL, and no HEAD check.

`getDocument` receives that URL with `withCredentials: true`, `isEvalSupported: false`, `disableAutoFetch: true`, and `disableStream: true`. pdf.js 4.10 documents `disableStream` as required for `disableAutoFetch` to stop prefetch. `disableRange` is left unset so range reads stay enabled. The worker is `new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url)`. The bytes are not copied into a blob and no worker file is copied under `public/`.

The viewer opens `pageStart` when it is inside `1..numPages`. Otherwise it shows preview unavailable and does not enable paging onto a different page. Previous and next stay inside `1..numPages`. Switching source or unmounting destroys the loading task and cancels the render task. Highlighting runs only while the current page is inside `pageStart..pageEnd`.

`cMapUrl` and `standardFontDataUrl` are unset. A file that needs those packs can fail into preview unavailable.

## Quote highlight

`matchQuoteInTextLayer` normalizes with NFKC, unified newlines, collapsed whitespace, and trim. Matching is case-sensitive. Zero matches or more than one match returns `[]`. `vision_extracted` and non-PDF citations return `[]`.

A drawn box is the text item's own transform rectangle, and only when every non-space character of that item is inside the single match. Partial items are not sliced. Right-to-left items extend to the left of the origin. If a fully covered item has no finite transform box, the whole highlight is dropped.

## Tests

`apps/web/src/lib/inspector/inspector.test.ts` covers location formatting, currency omitted versus supplied, deleted and exact-missing view flags, a stale 404, a `MissingPDFException`-shaped error (real `Error` with the constructor-assigned name and no `status`) plus non-404 failures keeping the quote, unique versus ambiguous versus mismatched quotes, vision and non-PDF highlights, full-item versus partial-item boxes, and exact-version URLs. The generation helpers ignore a stale load completion. The React viewer is not rendered in Vitest. Frontend inspector imports are extensionless, matching the rest of `apps/web`, so a production `next build` can mount the presenter (verified with an ephemeral harness route, removed after verification; no resolver alias).

## Future wiring

Do this only after Unit 04 answer detail and the Unit 06 shell are the verified surfaces the presenter reads. Do not invent their payloads here.

- After SSE completes, pass the saved `CitationSnapshot` as `source`. Pass `currencyLabel` only when that detail is authoritative. If it is absent, the badge stays `vN`.
- For a conflict the server already marked as two opposing citations, pass `opposingSource` and `selectedVersionId`. Do not infer the pair from the first two markers.
- On confirmed deletion, pass `sourceDeleted: true` with no `verbatimQuote`. Clear local excerpt state immediately.
- On `onExactSourceMissing`, revalidate that version. Leave the unavailable latch until the parent passes `sourceDeleted` or a different version.
- Desktop ≥1280px: one non-modal right pane, class `inspector-panel--pane`, 440–520px, no second overlay. Below that, one `OverlayDialog` drawer, and below 768px a full sheet. Restore focus and the center-column scroll position when it closes.
- Keep the file request on the exact version URL above. The Unit 02 route that serves it is not part of this branch.

## Acceptance

This slice is accepted for the helper tests and `pnpm --filter @rag/web typecheck`, `test`, and `build` on `t3/add-source-inspector-pdf-viewer`.

The unit is not accepted. The upload → scope → send → inspect → return journey and Light/Dark browser checks are still open. No committed route imports the viewer yet; an ephemeral production harness route mounted it, built with no resolver alias, and exercised it in Chrome against disposable PostgreSQL/Azurite (206 range reads painting the cited page with its highlight; exact-version 404 hiding quote/Open source and firing the callback once), then was removed.
