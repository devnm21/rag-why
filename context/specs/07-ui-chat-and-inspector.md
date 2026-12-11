# Unit 07 · Streaming chat and Source Inspector

`context/ui-context.md` (Interaction Contracts) governs copy and tokens. Penpot page `12` boards `12H`, `12J`, and `12K` are the inspector reference. Handoff annotations on those boards are not product copy. PDF locations in `CitationSnapshot` have page numbers only; section headings in the mockups are not a schema field.

The workspace chat and Source Inspector are mounted on the integrated Unit 04 send and retry API.

## This slice (wiring)

Shipped under `apps/web`, mounted from `/workspace`:

- `WorkspaceShell` composes the chat thread and composer beside the existing Unit 06 vault, briefs, upload, replacement, retry, and delete surfaces. `apps/web/src/app/workspace/page.tsx` reads only the `conversation` search param and passes a validated id to the shell.
- Conversation HTTP in `apps/web/src/lib/api/conversations.ts`: list/create/get/patch/delete plus one-POST send and retry. Responses are parsed with the shared Zod schemas; send/retry inputs are validated with `AdmitTurnInputSchema` / `RetryTurnInputSchema` (scope deduped first-seen). A non-2xx response is a JSON `ApiErrorEnvelope` and never starts a stream.
- SSE consumption in `apps/web/src/lib/chat/sse.ts` + `sendTurn.ts`: incremental frame parsing (split frames, multibyte UTF-8 across chunks), only `accepted` / `progress` / `done` / `interrupted` consumed, all other event names (including deltas) ignored, transport metadata dropped. Events are fenced to conversation, `clientTurnKey`, and attempt. On `done`, EOF, timeout, or an inconsistent event the client reconciles with an uncached GET of the conversation detail and renders a saved answer only when the detail carries `answer` with status `answered` | `abstained` | `conflict_flagged`. Reconnect never replays the POST. Detail-fetch failure shows `Couldn't check the answer` with `Check again` (refetch only, no re-POST). A rejected send preserves the draft and scope.
- Turn UX: create-on-first-valid-send (not on New chat); URL stores only the conversation id; Send disabled on empty draft or zero scope with Choose documents reachable; Cmd/Ctrl+Enter sends through the same function as the Send click, Enter inserts a newline, IME composition never submits; no Stop control. Retry reuses the in-session stored ready scope for that `clientTurnKey` (intersected with currently askable ids) and replaces the same assistant slot without a new user bubble; after reload the old scope is unknown and the user must choose documents in the composer before retry. Interrupted copy is `Answer interrupted` / `Retry question`. A 401 clears conversation, draft, selection, and inspector and follows the signed-out redirect.
- Markdown in `apps/web/src/components/chat/MessageMarkdown.tsx` + `MessageInline.tsx`: allowlisted paragraphs, lists, pipe tables (horizontal scroll region, `tabular-nums`, keyboard-scroll accessible name), fenced code, and emphasis only. No raw HTML, images, links, or `dangerouslySetInnerHTML`. Citation pills render only for markers 1..8 in eligible positions matching a validated citation on the same message, using the web mirror of `apps/api/src/rag/markers.ts` in `apps/web/src/lib/chat/markers.ts` (fenced/inline code, escapes, images, reference lines, and complete link spans are skipped). Pills are buttons with filename/version/location accessible names; a deleted citation opens the tombstone inspector. Abstained answers render saved content with a clear abstained label and zero pills.
- Inspector mounting in `apps/web/src/components/chat/InspectorHost.tsx` + `WorkspaceInspector.tsx`: the verified `SourceInspector` mounts once — non-modal pane (`inspector-panel--pane`, 440–520px) at >=1280px, one `OverlayDialog` drawer at 768–1279px, full-height sheet below 768px. Opening it replaces vault/scope/brief/delete surfaces; closing restores focus to the invoking citation control and the captured center-column scroll. Currency label comes from the live catalog active version id threaded through `WorkspaceDocument.activeVersionId` (`Active` / `Superseded`; omitted when unknown so the badge stays `vN`). `onExactSourceMissing` revalidates conversation detail uncached. Successful document delete immediately tombstones matching citations in the open conversation (no quote) and then reconciles from authoritative detail.
- Selection disappearance: ids dropped from the explicit selection by a catalog sync are flagged (`selectionReviewIds`), shown as a review banner over the remaining explicit ids, and block Send until the user reviews via Choose documents. Search still never changes selection.

Presenter slice (unchanged): `SourceInspector` renders one citation, or an explicit opposing pair; pure helpers format location/version, build the exact-version file URL, decide tombstone/unavailable/excerpt, and match quotes; `PdfViewer` is client-only lazy pdf.js 4.10.38 and is not re-exported from the inspector barrel.

## Boundary (wiring slice)

Edit only:

- `apps/web/src/components/chat/**`
- `apps/web/src/lib/chat/**`
- `apps/web/src/lib/api/conversations.ts` and `apps/web/src/lib/api/index.ts`
- `apps/web/src/components/workspace/**` (composition, `activeVersionId`, selection-review state)
- `apps/web/src/app/workspace/page.tsx` (conversation search param only)
- chat/inspector classes in `apps/web/src/app/globals.css`
- `apps/web/package.json` and `pnpm-lock.yaml` (`zod` direct dependency for SSE event schemas; `pdfjs-dist` pin unchanged)
- this spec and `context/progress-tracker.md`

Do not edit `packages/shared` or `apps/api`. Do not add `apps/web/src/app/api/**`. Vitest stays on `environment: "node"`.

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
  selectedMarker?: number;
  onSelectSource?: (marker: number) => void;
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
- `opposingSource` renders `Inspect both sources` and two cards. A selected marker opens the single viewer for that citation. Each card calls `onSelectSource(marker)`, so two citations can show different pages of the same exact file version.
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

## Wiring behavior (as shipped)

- After SSE completes (or ends inconsistently), pass the saved `CitationSnapshot` from authoritative detail as `source`. Pass `currencyLabel` only when the live catalog's active version id is known. If it is absent, the badge stays `vN`.
- Conflict `Inspect both` requires a canonical pair `{ issue, left: { marker, value }, right: { marker, value } }` on the authenticated detail for that message whose markers both exist on its validated citations (`apps/web/src/lib/chat/conflict.ts`). The API supplies the optional `conflictPair` when the saved conflict table and its validated citations identify both sides.
- On confirmed deletion, matching citations in the open conversation become `sourceDeleted: true` with no `verbatimQuote` immediately (answer body kept), then the conversation reconciles from authoritative detail with the tombstone re-applied.
- On `onExactSourceMissing`, the parent revalidates conversation detail uncached. The presenter's unavailable latch stays for that version.
- Desktop ≥1280px: one non-modal right pane, class `inspector-panel--pane`, 440–520px, no second overlay. Below that, one `OverlayDialog` drawer, and below 768px a full sheet. Closing restores focus to the invoking citation and the captured center-column scroll position; the draft is preserved throughout.

### Inspector dismiss and history

- One close path for ×, `Back to answer`, Escape, and browser Back: clear the selection, refocus the invoking control when still connected (otherwise the composer draft textarea), restore the captured center-column scroll, and keep the draft and thread mounted. The pane (≥1280px) additionally owns a document Escape listener that ignores the key when an `[aria-modal="true"]` dialog is open or the event was already prevented; drawer/sheet keep only `OverlayDialog`'s listener. On open the pane focuses its `Back to answer` button once per mount; drawer/sheet keep `OverlayDialog`'s close-button focus.
- While open, the shell owns exactly one history entry pushed with `history.pushState` of the current URL (same path and query; no Next router push). The inspector payload is `history.state.ragWhyInspector` and holds only opaque ids — `conversationId`, `clientTurnKey`, `marker` (1–8), optional `opposingClientTurnKey`/`opposingMarker`/`selectedMarker`, and a numeric `generation` — parsed strictly with Zod (`apps/web/src/lib/chat/inspectorHistory.ts`); unknown keys (quote, filename, scope, draft) reject. Sibling history keys (Next router state) are preserved on push, replace, and strip. Opening is the only push: `selectedMarker` changes and switching citations replace the entry, and rewriting the identical record is a no-op. PDF page state stays inside `PdfViewer`.
- Browser Back pops the entry and closes through the same path without navigating away; close controls call `history.back()` once when the current entry is ours, with the resulting popstate suppressed so it cannot reopen, then focus and center scroll are applied again after that pop. Browser Forward reopens only after a fresh authorized `getConversation` (no-store) whose detail still resolves the turn and citation identity (both sides of an opposing pair; `selectedMarker` must be a resolved marker). That detail is applied to the open conversation before the inspector paints. Nothing (quote, filename, scope, draft) is ever painted from `history.state`. A 401 follows the existing unauthorized redirect; any other fetch failure, an adopt refusal, or missing identity leaves the inspector closed and strips only the inspector payload from the current entry with `replaceState`. Ordinary popstate navigation is left to Next.
- New chat, unauthorized/session change, and conversation-id change invalidate before the existing `router.replace(..., { scroll: false })`: bump the ref-only generation and `replaceState`-strip our payload (never `history.back()`, which would keep the ids in the forward stack). Forward entries from an older generation never reopen or fetch; when observed they are stripped.
- The file request stays on the exact version URL above via the existing `PdfViewer`.
- Request ownership follows the session epoch (`apps/web/src/lib/chat/sessionEpoch.ts`): `sendMessage` and `retryTurn` claim a single slot keyed by the captured epoch and release it in `finally` only when still the holder. Bumping the epoch (New chat / 401) does not clear the slot, so a fresh conversation can send while the stale request settles in the background (no transport abort; its state writes stay fenced by `isEpochCurrent`), and a stale `finally` cannot drop the new epoch's ownership. A second claim in the same epoch fails.

## Tests (wiring slice)

- `apps/web/src/lib/chat/sse.test.ts` — frame splitting across chunks, CRLF, dropped metadata, ignored delta/unknown events, malformed payloads, multibyte UTF-8 split across stream chunks, conversation/key/attempt fencing, and reconcile decisions (saved vs interrupted vs couldn't-check) through an in-memory stream fixture only. No path fabricates answer markdown when detail has no saved answer.
- `apps/web/src/lib/chat/composer.test.ts` — send blocked at empty scope/draft/review, retry-after-reload does not invent scope, Cmd/Ctrl+Enter vs Enter vs IME.
- `apps/web/src/lib/chat/markers.test.ts` — eligibility boundaries mirroring `apps/api/src/rag/markers.ts`.
- `apps/web/src/components/chat/MessageMarkdown.test.ts` — server-rendered markdown: link-label markers are not pills, table-cell markers are, abstained has zero pills, deleted citations render tombstone data with no quote, interrupted/couldn't-check chrome, conflict without a pair offers no Inspect both.
- `apps/web/src/lib/chat/conflict-focus.test.ts` — conflict-pair extraction limits, currency labels, inspector presentation breakpoints, close-focus target (invoker-or-composer fallback), scroll capture, delete tombstoning.
- `apps/web/src/lib/chat/inspectorHistory.test.ts` — ids-only strict parse (quote/filename/scope/draft/unknown keys rejected), open-pushes-once vs selectedMarker-replace vs same-record-no-op, identity resolution against detail, popstate classification (Back closes, own back() ignored, generation mismatch strips instead of reopening).
- `workspace-model.test.ts` extended for the selection-disappearance review flag.
- `apps/web/src/lib/chat/sessionEpoch.test.ts` — epoch guard plus deferred-promise ownership sequences for both send and retry: epoch 0 left unsettled, bump to epoch 1, fresh claim succeeds while epoch 0 is gated, settling epoch 0 first writes nothing and does not release epoch 1, a second epoch-1 claim fails while held, and the epoch-1 turn then completes. No timers.

## Acceptance

Typecheck, 381 tests, and the production build passed on integrated commit `16223ec`. A compiled local stack with disposable PostgreSQL, Azurite, and a deterministic model passed upload to ready, question submission, SSE progress and committed detail, retry in place, unsupported abstention, automatic replacement, exact original file access, and deletion with citation scrubbing. This exercised the public Next.js origin. An earlier mounted presenter check verified PDF page navigation, unique native-text highlighting, range reads, and unavailable state on an exact-version 404.

A production browser run on `16223ec` verified explicit scope, SSE progress and committed detail, unsupported abstention, exact v1 preview and highlight after v2 activated, and excerpt removal with the inspector open during deletion. Closing the desktop pane returned focus to the invoking citation and kept the draft. Headless Chrome measured no horizontal overflow at 1440px, 900px, or 320px with 200% text. The tablet and mobile inspectors trapped focus and closed on Escape. The PDF in that run loaded with 200 responses. Range reads were verified separately using a larger PDF.

The inspector follow-up verified desktop Escape, browser Back and Forward, citation focus, draft retention, and recovery of a 123px transcript scroll position with a real PDF citation. On the integrated build, Back during a delayed Forward fetch kept the inspector closed. Forward after sign-out cleared private state and redirected to sign-in.

The integrated stack passed upload → ready → scope → ask → inspect → return with synthetic TXT fixtures at 1440px, 900px, and 320px in both themes. At 320px the root font was 32px for 200% text. Each run showed the scoped filename and saved excerpt, restored focus and draft, fit the viewport without horizontal scrolling, and reported zero page errors or unhandled rejections.

The API exposes cancellation. The workspace offers retry after an interruption.
