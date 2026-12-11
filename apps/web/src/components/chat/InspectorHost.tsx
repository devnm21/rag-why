"use client";

import { useEffect, type RefObject } from "react";
import { OverlayDialog } from "../ui/OverlayDialog";
import { SourceInspector, type InspectorSource } from "../inspector";
import type { InspectorPresentation } from "../../lib/chat/focus";

export type InspectorHostProps = {
  source: InspectorSource;
  opposingSource?: InspectorSource | undefined;
  selectedMarker?: number | undefined;
  onSelectSource?: ((marker: number) => void) | undefined;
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
  selectedMarker,
  onSelectSource,
  onExactSourceMissing,
  onClose,
  presentation,
  invokerRef,
}: InspectorHostProps) {
  // The non-modal pane has no OverlayDialog Escape listener, so it owns one.
  // Drawer/sheet keep OverlayDialog's listener only.
  useEffect(() => {
    if (presentation !== "pane") {
      return;
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented) {
        return;
      }
      if (document.querySelector('[aria-modal="true"]') !== null) {
        return;
      }
      event.preventDefault();
      onClose();
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [presentation, onClose]);

  if (presentation === "pane") {
    return (
      <aside className="inspector-panel--pane ws-inspector-pane" aria-label="Source inspector">
        <SourceInspector
          source={source}
          opposingSource={opposingSource}
          selectedMarker={selectedMarker}
          onSelectSource={onSelectSource}
          onExactSourceMissing={onExactSourceMissing}
          onClose={onClose}
          autoFocusBackButton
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
        selectedMarker={selectedMarker}
        onSelectSource={onSelectSource}
        onExactSourceMissing={onExactSourceMissing}
        onClose={onClose}
      />
    </OverlayDialog>
  );
}
