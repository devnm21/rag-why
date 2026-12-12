import { assertNever } from "@rag/shared";

export type VaultDragPhase = "idle" | "active";

export type VaultDragKind = "enter" | "over" | "leave" | "drop";

export type VaultDragInput = {
  kind: VaultDragKind;
  phase: VaultDragPhase;
  carriesFiles: boolean;
  leavingIntoChild: boolean;
  fileCount: number;
};

export type VaultDragResult = {
  phase: VaultDragPhase;
  preventDefault: boolean;
  dropped: boolean;
};

/** File drags advertise the "Files" type. Text and element drags do not. */
export function dragCarriesFiles(types: ArrayLike<string> | null | undefined): boolean {
  return Array.from(types ?? []).includes("Files");
}

export function dropzoneClassName(phase: VaultDragPhase): string {
  switch (phase) {
    case "idle":
      return "ws-field ws-dropzone";
    case "active":
      return "ws-field ws-dropzone ws-dropzone--active";
    default:
      return assertNever(phase);
  }
}

/**
 * Highlight the upload field only for file drags, and accept a drop when
 * the transfer actually contains files (some browsers clear `types` on drop).
 */
export function applyVaultDrag(input: VaultDragInput): VaultDragResult {
  switch (input.kind) {
    case "enter":
    case "over":
      if (!input.carriesFiles) {
        return { phase: input.phase, preventDefault: false, dropped: false };
      }
      return { phase: "active", preventDefault: true, dropped: false };
    case "leave":
      if (input.leavingIntoChild) {
        return { phase: input.phase, preventDefault: false, dropped: false };
      }
      return { phase: "idle", preventDefault: false, dropped: false };
    case "drop": {
      const acceptFiles = input.carriesFiles || input.fileCount > 0;
      return {
        phase: "idle",
        preventDefault: acceptFiles,
        dropped: input.fileCount > 0,
      };
    }
    default:
      return assertNever(input.kind);
  }
}
