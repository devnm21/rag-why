"use client";

import React from "react";
import type { CitationSnapshot } from "@rag/shared";
import type { RefObject } from "react";
import { InspectorHost } from "./InspectorHost";
import { currencyLabelFor } from "../../lib/chat/conflict";
import type { InspectorPresentation } from "../../lib/chat/focus";
import type { ChatTurnView } from "../../lib/chat/turnView";

export type InspectorSelection = {
  clientTurnKey: string;
  marker: number;
  opposingClientTurnKey?: string;
  opposingMarker?: number;
  selectedVersionId?: string;
};

type WorkspaceInspectorProps = {
  selection: InspectorSelection;
  turns: readonly ChatTurnView[];
  activeVersionByDocumentId: ReadonlyMap<string, string | null>;
  presentation: InspectorPresentation;
  invokerRef: RefObject<HTMLElement | null>;
  onSelectSource: (versionId: string) => void;
  onExactSourceMissing: () => void;
  onClose: () => void;
};

function resolveCitation(
  turns: readonly ChatTurnView[],
  clientTurnKey: string | undefined,
  marker: number | undefined,
): CitationSnapshot | null {
  if (clientTurnKey === undefined || marker === undefined) {
    return null;
  }
  const turn = turns.find((candidate) => candidate.clientTurnKey === clientTurnKey);
  return turn?.answer?.citations.find((citation) => citation.marker === marker) ?? null;
}

/**
 * Resolves the live citation (post-delete tombstones included) for the
 * current selection and mounts the inspector once, in the given presentation.
 */
export function WorkspaceInspector({
  selection,
  turns,
  activeVersionByDocumentId,
  presentation,
  invokerRef,
  onSelectSource,
  onExactSourceMissing,
  onClose,
}: WorkspaceInspectorProps) {
  const citation = resolveCitation(turns, selection.clientTurnKey, selection.marker);
  if (citation === null) {
    return null;
  }
  const opposingCitation = resolveCitation(
    turns,
    selection.opposingClientTurnKey,
    selection.opposingMarker,
  );
  const currencyFor = (candidate: CitationSnapshot): string | undefined =>
    currencyLabelFor(
      candidate.versionId,
      activeVersionByDocumentId.get(candidate.documentId) ?? null,
    );

  return (
    <InspectorHost
      source={{ citation, currencyLabel: currencyFor(citation) }}
      opposingSource={
        opposingCitation
          ? { citation: opposingCitation, currencyLabel: currencyFor(opposingCitation) }
          : undefined
      }
      selectedVersionId={selection.selectedVersionId}
      onSelectSource={onSelectSource}
      onExactSourceMissing={onExactSourceMissing}
      onClose={onClose}
      presentation={presentation}
      invokerRef={invokerRef}
    />
  );
}
