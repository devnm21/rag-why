import { assertNever, type DocumentSummary } from "@rag/shared";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  checkUpload,
  createDocument,
  createVersion,
  deleteDocument,
  DocumentApiError,
  isUnauthorized,
  listDocuments,
  retryVersion,
} from "../../lib/api";
import type { CatalogState } from "./VaultPanel";
import type { UploadItem } from "./UploadPanel";
import {
  displayMessageForError,
  isAskable,
  resolveAcceptedVersion,
  mergeDocumentLists,
  planPreflight,
  removeDocument,
  toWorkspaceDocument,
  upsertDocument,
  type PreflightChoice,
  type WorkspaceAction,
  type WorkspaceDocument,
} from "./workspace-model";

const POLL_INTERVAL_MS = 2500;

function errorMessage(error: unknown): string {
  if (error instanceof DocumentApiError) {
    return displayMessageForError(error.code, error.message);
  }
  return "Something went wrong. Please try again.";
}

let uploadItemCounter = 0;

function newUploadItem(file: File): UploadItem {
  uploadItemCounter += 1;
  return {
    id: `upload-${Date.now()}-${uploadItemCounter}`,
    file,
    fileName: file.name,
    stage: "checking",
    message: null,
    preflight: null,
    documentId: null,
    versionId: null,
  };
}

export type DocumentCatalog = {
  workspaceDocuments: readonly WorkspaceDocument[];
  catalogState: CatalogState;
  loadError: string | null;
  loadCatalog: () => Promise<void>;
  actionError: string | null;
  uploadItems: readonly UploadItem[];
  fileInputRef: React.RefObject<HTMLInputElement | null>;
  replaceInputRef: React.RefObject<HTMLInputElement | null>;
  chooseFiles: () => void;
  chooseReplacementFile: (documentId: string) => void;
  handleFilesSelected: (fileList: FileList | null) => void;
  handleReplacementFileSelected: (fileList: FileList | null) => void;
  handleResolveChoice: (item: UploadItem, choice: PreflightChoice) => void;
  handleRetryDocument: (document: WorkspaceDocument) => Promise<void>;
  deleteTarget: WorkspaceDocument | null;
  setDeleteTarget: (document: WorkspaceDocument | null) => void;
  deleteError: string | null;
  setDeleteError: (message: string | null) => void;
  deleting: boolean;
  confirmDelete: () => Promise<void>;
};

export function useDocumentCatalog(
  dispatch: React.Dispatch<WorkspaceAction>,
  options?: {
    onDocumentDeleted?: (documentId: string) => void;
    onUploadAttention?: () => void;
  },
): DocumentCatalog {
  const router = useRouter();
  const [documents, setDocuments] = useState<readonly DocumentSummary[]>([]);
  const [catalogState, setCatalogState] = useState<CatalogState>("loading");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [uploadItems, setUploadItems] = useState<readonly UploadItem[]>([]);
  const [deleteTarget, setDeleteTarget] = useState<WorkspaceDocument | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const onDocumentDeletedRef = useRef(options?.onDocumentDeleted);
  onDocumentDeletedRef.current = options?.onDocumentDeleted;
  const onUploadAttentionRef = useRef(options?.onUploadAttention);
  onUploadAttentionRef.current = options?.onUploadAttention;

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const replaceInputRef = useRef<HTMLInputElement | null>(null);
  const replaceTargetIdRef = useRef<string | null>(null);
  const documentsRef = useRef<readonly DocumentSummary[]>([]);
  const tombstonesRef = useRef<Set<string>>(new Set());
  const pollSeqRef = useRef(0);
  const lastAppliedPollSeqRef = useRef(0);
  const pollInFlightRef = useRef(false);
  const mutationClockRef = useRef(0);
  const mutationEpochRef = useRef<Map<string, number>>(new Map());

  const workspaceDocuments = useMemo(
    () => documents.map(toWorkspaceDocument),
    [documents],
  );

  const noteMutation = useCallback((documentId: string) => {
    mutationClockRef.current += 1;
    mutationEpochRef.current.set(documentId, mutationClockRef.current);
  }, []);

  const applyDocuments = useCallback(
    (next: readonly DocumentSummary[]) => {
      documentsRef.current = next;
      setDocuments(next);
      const mapped = next.map(toWorkspaceDocument);
      dispatch({
        type: "documents-synced",
        presentIds: mapped.map((document) => document.id),
        askableIds: mapped.filter(isAskable).map((document) => document.id),
      });
    },
    [dispatch],
  );

  const handleUnauthorized = useCallback(
    (error: unknown): boolean => {
      if (isUnauthorized(error)) {
        router.replace("/sign-in");
        return true;
      }
      return false;
    },
    [router],
  );

  const loadCatalog = useCallback(async () => {
    setCatalogState("loading");
    setLoadError(null);
    try {
      const fresh = await listDocuments();
      applyDocuments(mergeDocumentLists(documentsRef.current, fresh, tombstonesRef.current));
      setCatalogState("ready");
    } catch (error) {
      if (handleUnauthorized(error)) {
        return;
      }
      setCatalogState("error");
      setLoadError(errorMessage(error));
    }
  }, [applyDocuments, handleUnauthorized]);

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  const hasPending = documents.some(
    (document) =>
      document.latestVersion?.status === "queued" ||
      document.latestVersion?.status === "processing",
  );

  useEffect(() => {
    if (!hasPending) {
      return;
    }
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "visible" || pollInFlightRef.current) {
        return;
      }
      pollInFlightRef.current = true;
      pollSeqRef.current += 1;
      const seq = pollSeqRef.current;
      const epochsAtStart = new Map(mutationEpochRef.current);
      void listDocuments()
        .then((fresh) => {
          if (seq < lastAppliedPollSeqRef.current) {
            return;
          }
          lastAppliedPollSeqRef.current = seq;
          const ignoreIds = new Set<string>();
          for (const [id, epoch] of mutationEpochRef.current) {
            if (epochsAtStart.get(id) !== epoch) {
              ignoreIds.add(id);
            }
          }
          applyDocuments(
            mergeDocumentLists(
              documentsRef.current,
              fresh,
              tombstonesRef.current,
              ignoreIds,
            ),
          );
        })
        .catch((error: unknown) => {
          handleUnauthorized(error);
        })
        .finally(() => {
          pollInFlightRef.current = false;
        });
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [applyDocuments, handleUnauthorized, hasPending]);

  useEffect(() => {
    setUploadItems((previous) => {
      let changed = false;
      const next = previous.map((item) => {
        const tracksLatest =
          item.stage === "preparing" ||
          item.stage === "storing" ||
          item.stage === "failed";
        if (!item.documentId || !item.versionId || !tracksLatest) {
          return item;
        }
        const doc = documents.find((entry) => entry.id === item.documentId);
        if (!doc) {
          return item;
        }
        const outcome = resolveAcceptedVersion(doc, item.versionId);
        if (!outcome) {
          return item;
        }
        if (outcome.stage === "ready") {
          changed = true;
          return { ...item, stage: "ready" as const, message: null };
        }
        if (outcome.stage === "failed") {
          if (item.stage === "failed" && item.message === outcome.message) {
            return item;
          }
          changed = true;
          return { ...item, stage: "failed" as const, message: outcome.message };
        }
        if (item.stage !== "preparing") {
          changed = true;
          return { ...item, stage: "preparing" as const, message: null };
        }
        return item;
      });
      return changed ? next : previous;
    });
  }, [documents]);

  const confirmDelete = useCallback(async () => {
    const target = deleteTarget;
    if (!target || deleting) {
      return;
    }
    setDeleting(true);
    setDeleteError(null);
    try {
      await deleteDocument(target.id);
      tombstonesRef.current.add(target.id);
      noteMutation(target.id);
      applyDocuments(removeDocument(documentsRef.current, target.id));
      dispatch({ type: "document-removed", documentId: target.id });
      onDocumentDeletedRef.current?.(target.id);
      setDeleteTarget(null);
    } catch (error) {
      if (!handleUnauthorized(error)) {
        setDeleteError(errorMessage(error));
      }
    } finally {
      setDeleting(false);
    }
  }, [applyDocuments, deleting, deleteTarget, dispatch, handleUnauthorized, noteMutation]);

  const handleRetryDocument = useCallback(
    async (document: WorkspaceDocument) => {
      if (!document.latestVersionId) {
        return;
      }
      setActionError(null);
      try {
        const updated = await retryVersion(document.id, document.latestVersionId);
        noteMutation(updated.id);
        applyDocuments(upsertDocument(documentsRef.current, updated, tombstonesRef.current));
      } catch (error) {
        if (!handleUnauthorized(error)) {
          setActionError(errorMessage(error));
        }
      }
    },
    [applyDocuments, handleUnauthorized, noteMutation],
  );

  function updateUploadItem(itemId: string, patch: Partial<UploadItem>) {
    setUploadItems((previous) =>
      previous.map((item) => (item.id === itemId ? { ...item, ...patch } : item)),
    );
  }

  async function storeAsNew(item: UploadItem) {
    updateUploadItem(item.id, { stage: "storing", message: null });
    try {
      const created = await createDocument(item.file);
      noteMutation(created.id);
      applyDocuments(upsertDocument(documentsRef.current, created, tombstonesRef.current));
      updateUploadItem(item.id, {
        stage: "preparing",
        documentId: created.id,
        versionId: created.latestVersion?.id ?? null,
        message: null,
      });
    } catch (error) {
      if (!handleUnauthorized(error)) {
        updateUploadItem(item.id, { stage: "failed", message: errorMessage(error) });
      }
    }
  }

  async function storeAsUpdate(item: UploadItem, targetDocumentId: string) {
    updateUploadItem(item.id, { stage: "storing", message: null });
    try {
      const updated = await createVersion(targetDocumentId, item.file);
      noteMutation(updated.id);
      applyDocuments(upsertDocument(documentsRef.current, updated, tombstonesRef.current));
      updateUploadItem(item.id, {
        stage: "preparing",
        documentId: updated.id,
        versionId: updated.latestVersion?.id ?? null,
        message: null,
      });
    } catch (error) {
      if (!handleUnauthorized(error)) {
        updateUploadItem(item.id, { stage: "failed", message: errorMessage(error) });
      }
    }
  }

  async function processBatch(items: readonly UploadItem[]) {
    for (const item of items) {
      try {
        const preflight = await checkUpload(item.file);
        const plan = planPreflight(preflight, null);
        switch (plan.kind) {
          case "new-document":
            await storeAsNew(item);
            break;
          case "needs-choice":
          case "needs-target":
            updateUploadItem(item.id, {
              stage: "needs-choice",
              preflight,
              message: null,
            });
            break;
          case "update-version":
          case "keep-separate":
          case "cancelled":
            updateUploadItem(item.id, { stage: "cancelled", preflight });
            break;
          default:
            assertNever(plan);
        }
      } catch (error) {
        if (handleUnauthorized(error)) {
          return;
        }
        updateUploadItem(item.id, { stage: "failed", message: errorMessage(error) });
      }
    }
  }

  function handleFilesSelected(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) {
      return;
    }
    const items = Array.from(fileList).map(newUploadItem);
    setUploadItems((previous) => [...previous, ...items]);
    onUploadAttentionRef.current?.();
    void processBatch(items);
  }

  function handleReplacementFileSelected(fileList: FileList | null) {
    const targetDocumentId = replaceTargetIdRef.current;
    replaceTargetIdRef.current = null;
    const file = fileList?.[0];
    if (!targetDocumentId || !file) {
      return;
    }
    const item = { ...newUploadItem(file), stage: "storing" as const };
    setUploadItems((previous) => [...previous, item]);
    onUploadAttentionRef.current?.();
    void storeAsUpdate(item, targetDocumentId);
  }

  function handleResolveChoice(item: UploadItem, choice: PreflightChoice) {
    if (!item.preflight) {
      return;
    }
    const plan = planPreflight(item.preflight, choice);
    switch (plan.kind) {
      case "cancelled":
        updateUploadItem(item.id, { stage: "cancelled", message: null });
        break;
      case "keep-separate":
        void storeAsNew(item);
        break;
      case "update-version":
        void storeAsUpdate(item, plan.documentId);
        break;
      case "needs-choice":
      case "needs-target":
        updateUploadItem(item.id, {
          stage: "needs-choice",
          message: "Choose which document this file should update.",
        });
        break;
      case "new-document":
        void storeAsNew(item);
        break;
      default:
        assertNever(plan);
    }
  }

  function chooseFiles() {
    fileInputRef.current?.click();
  }

  function chooseReplacementFile(documentId: string) {
    replaceTargetIdRef.current = documentId;
    replaceInputRef.current?.click();
  }

  return {
    workspaceDocuments,
    catalogState,
    loadError,
    loadCatalog,
    actionError,
    uploadItems,
    fileInputRef,
    replaceInputRef,
    chooseFiles,
    chooseReplacementFile,
    handleFilesSelected,
    handleReplacementFileSelected,
    handleResolveChoice,
    handleRetryDocument,
    deleteTarget,
    setDeleteTarget,
    deleteError,
    setDeleteError,
    deleting,
    confirmDelete,
  };
}
