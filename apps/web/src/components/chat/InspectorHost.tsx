"use client";

import type { RefObject } from "react";
import { OverlayDialog } from "../ui/OverlayDialog";
import { SourceInspector, type InspectorSource } from "../inspector";
import type { InspectorPresentation } from "../../lib/chat/focus";

export type InspectorHostProps = {
  source: InspectorSource;
  opposingSource?: InspectorSource | undefined;
  selectedVersionId?: string | undefined;
  onSelectSource?: ((versionId: string) => void) | undefined;
  onExactSourceMissing?: ((versionId: string) => void) | undefined;
  onClose: () => void;
  presentation: InspectorPresentation;
  invokerRef: RefObject<HTMLElement | null>;
};

/**
 * Mounts the verified SourceInspector exactly once: a non-modal right pane
 * on desktop, or one OverlayDialog drawer/sheet below desktop width.
 */
export function InspectorHost({
  source,
  opposingSource,
  selectedVersionId,
  onSelectSource,
  onExactSourceMissing,
  onClose,
  presentation,
  invokerRef,
}: InspectorHostProps) {
  if (presentation === "pane") {
    return (
      <aside className="inspector-panel--pane ws-inspector-pane" aria-label="Source inspector">
        <SourceInspector
          source={source}
          opposingSource={opposingSource}
          selectedVersionId={selectedVersionId}
          onSelectSource={onSelectSource}
          onExactSourceMissing={onExactSourceMissing}
          onClose={onClose}
        />
      </aside>
    );
  }
  return (
    <OverlayDialog
      title="Source inspector"
      closeLabel="Close"
      variant={presentation === "sheet" ? "sheet" : "drawer"}
      invokerRef={invokerRef}
      onClose={onClose}
    >
      <SourceInspector
        source={source}
        opposingSource={opposingSource}
        selectedVersionId={selectedVersionId}
        onSelectSource={onSelectSource}
        onExactSourceMissing={onExactSourceMissing}
        onClose={onClose}
      />
    </OverlayDialog>
  );
}
