"use client";

import type { CitationSnapshot } from "@rag/shared";
import { ArrowLeft, ExternalLink } from "lucide-react";
import dynamic from "next/dynamic";
import React, { useEffect, useRef, useState } from "react";
import { exactVersionFileUrl, openSourceUrl } from "../../lib/inspector/location";
import { deriveInspectorView } from "../../lib/inspector/state";

// pdfjs touches browser globals: load the viewer client-only, never on the server.
const PdfViewer = dynamic(() => import("./PdfViewer").then((m) => m.PdfViewer), {
  ssr: false,
  loading: () => (
    <p className="inspector-viewer-status" aria-live="polite">
      Loading page
    </p>
  ),
});

export type InspectorSource = {
  citation: CitationSnapshot;
  /** Authoritative currency label from the parent. Omit means show vN only. */
  currencyLabel?: string;
};

export type SourceInspectorProps = {
  source: InspectorSource;
  /** Set only when the parent already decided these two are the opposing pair. */
  opposingSource?: InspectorSource;
  /** Parent chooses which citation (by marker) the single PDF viewer shows. Required when opposingSource is set; ignored otherwise. */
  selectedMarker?: number;
  onSelectSource?: ((marker: number) => void) | undefined;
  /** Called once when the exact-version file request returns 404. Parent revalidates detail. */
  onExactSourceMissing?: ((versionId: string) => void) | undefined;
  onClose?: (() => void) | undefined;
  /** Desktop pane only: focus "Back to answer" once on mount. */
  autoFocusBackButton?: boolean | undefined;
};

function SourceCard({
  item,
  missingVersionId,
  selectable,
  selected,
  showCardHeader,
  onSelect,
}: {
  item: InspectorSource;
  missingVersionId: string | null;
  selectable: boolean;
  selected: boolean;
  showCardHeader: boolean;
  onSelect?: ((marker: number) => void) | undefined;
}) {
  const { citation } = item;
  const view = deriveInspectorView(citation, {
    currencyLabel: item.currencyLabel,
    missingVersionId,
  });

  const header = (
    <>
      <span className="inspector-card-head">
        <span className="inspector-filename">{view.filename}</span>
        <span className="inspector-version-badge">{view.versionLabel}</span>
      </span>
      <span className="inspector-location">{view.locationLabel}</span>
    </>
  );

  const body = (
    <>
      {view.showDeleted ? <p className="inspector-deleted">Source deleted</p> : null}
      {view.showExactSourceMissing ? (
        <p className="inspector-missing" aria-live="polite">
          This exact source version is unavailable.
        </p>
      ) : null}
      {view.showExcerpt && !citation.sourceDeleted ? (
        <span className="inspector-excerpt">
          <span className="inspector-excerpt-label">{view.excerptLabel}</span>
          <span className="inspector-excerpt-text">{citation.verbatimQuote}</span>
        </span>
      ) : null}
    </>
  );

  return (
    <article
      className={`inspector-card${selected ? " inspector-card--selected" : ""}`}
      aria-current={selectable && selected ? "true" : undefined}
    >
      {selectable ? (
        <button
          type="button"
          className="inspector-card-main"
          aria-pressed={selected}
          onClick={() => onSelect?.(citation.marker)}
        >
          {showCardHeader ? header : null}
          {body}
        </button>
      ) : (
        <div className="inspector-card-main inspector-card-main--static">
          {showCardHeader ? header : null}
          {body}
        </div>
      )}
      {view.showOpenSource ? (
        <a
          className="inspector-open-source"
          href={openSourceUrl(citation.documentId, citation.versionId, citation.location)}
          target="_blank"
          rel="noreferrer"
        >
          <ExternalLink className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
          Open source
        </a>
      ) : null}
    </article>
  );
}

export function SourceInspector({
  source,
  opposingSource,
  selectedMarker,
  onSelectSource,
  onExactSourceMissing,
  onClose,
  autoFocusBackButton,
}: SourceInspectorProps) {
  const [missingVersionId, setMissingVersionId] = useState<string | null>(null);
  const notifiedRef = useRef<string | null>(null);
  const backButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (autoFocusBackButton) {
      backButtonRef.current?.focus({ preventScroll: true });
    }
  }, [autoFocusBackButton]);

  const pair = opposingSource !== undefined;
  const sources = pair ? [source, opposingSource] : [source];
  const selectedItem = pair
    ? sources.find((item) => item.citation.marker === selectedMarker)
    : source;
  const selectedCitation = selectedItem?.citation;
  const selectedCitedPage =
    selectedCitation?.location.kind === "pdf" ? selectedCitation.location.pageStart : 1;
  const selectedCitedPageEnd =
    selectedCitation?.location.kind === "pdf" ? selectedCitation.location.pageEnd : 1;
  const selectedView = selectedCitation
    ? deriveInspectorView(selectedCitation, {
        currencyLabel: selectedItem.currencyLabel,
        missingVersionId,
      })
    : null;

  const handleExactSourceMissing = (versionId: string): void => {
    // A 404 for a previous selection must not clear the newly selected source.
    if (!selectedCitation || versionId !== selectedCitation.versionId) return;
    setMissingVersionId(versionId);
    if (notifiedRef.current !== versionId) {
      notifiedRef.current = versionId;
      onExactSourceMissing?.(versionId);
    }
  };

  return (
    <section className="inspector-panel" aria-label="Source inspector">
      <div className="inspector-header">
        {selectedView ? (
          <span className="inspector-header-titles">
            <span className="inspector-filename">{selectedView.filename}</span>
            <span className="inspector-version-badge">{selectedView.versionLabel}</span>
            <span className="inspector-location">{selectedView.locationLabel}</span>
          </span>
        ) : null}
        {onClose ? (
          <button
            ref={backButtonRef}
            type="button"
            className="inspector-back"
            onClick={onClose}
          >
            <ArrowLeft className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            Back to answer
          </button>
        ) : null}
      </div>

      <div className="inspector-body">
        {pair ? <h3 className="inspector-pair-heading">Inspect both sources</h3> : null}

        <div className="inspector-cards">
          {sources.map((item) => (
            <SourceCard
              key={item.citation.marker}
              item={item}
              missingVersionId={missingVersionId}
              selectable={pair}
              showCardHeader={pair}
              selected={pair && item.citation.marker === selectedCitation?.marker}
              onSelect={onSelectSource}
            />
          ))}
        </div>

        {selectedView?.showViewer && selectedCitation && !selectedCitation.sourceDeleted ? (
          <PdfViewer
            key={`${selectedCitation.versionId}:${selectedCitation.marker}:${selectedCitedPage}:${selectedCitedPageEnd}`}
            url={exactVersionFileUrl(selectedCitation.documentId, selectedCitation.versionId)}
            versionId={selectedCitation.versionId}
            citedPage={selectedCitedPage}
            citedPageEnd={selectedCitedPageEnd}
            verbatimQuote={selectedCitation.verbatimQuote}
            extractionSource={selectedCitation.extractionSource}
            onExactSourceMissing={handleExactSourceMissing}
          />
        ) : null}
      </div>
    </section>
  );
}
