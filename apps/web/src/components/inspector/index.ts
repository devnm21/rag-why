export { SourceInspector } from "./SourceInspector";
export type { InspectorSource, SourceInspectorProps } from "./SourceInspector";
// PdfViewer is intentionally not re-exported here: the presenter loads it via
// next/dynamic (ssr: false) so pdf.js never enters a server bundle.
export {
  exactVersionFileUrl,
  formatSourceLocation,
  formatVersionLabel,
  openSourceUrl,
} from "../../lib/inspector/location";
export {
  getCitationHighlightBounds,
  matchQuoteInTextLayer,
  normalizeForMatch,
} from "../../lib/inspector/match";
export type { QuoteBounds, TextLayerItem } from "../../lib/inspector/match";
export {
  classifyPdfLoadError,
  completeLoad,
  deriveInspectorView,
  deriveSourceView,
  initialLoadState,
  isCurrentLoad,
  startLoad,
} from "../../lib/inspector/state";
export type { InspectorLoadState, InspectorSourceView } from "../../lib/inspector/state";
