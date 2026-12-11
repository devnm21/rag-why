export { SourceInspector } from "./SourceInspector.js";
export type { InspectorSource, SourceInspectorProps } from "./SourceInspector.js";
// PdfViewer is intentionally not re-exported here: the presenter loads it via
// next/dynamic (ssr: false) so pdf.js never enters a server bundle.
export {
  exactVersionFileUrl,
  formatSourceLocation,
  formatVersionLabel,
  openSourceUrl,
} from "../../lib/inspector/location.js";
export {
  getCitationHighlightBounds,
  matchQuoteInTextLayer,
  normalizeForMatch,
} from "../../lib/inspector/match.js";
export type { QuoteBounds, TextLayerItem } from "../../lib/inspector/match.js";
export {
  classifyPdfLoadError,
  completeLoad,
  deriveInspectorView,
  deriveSourceView,
  initialLoadState,
  isCurrentLoad,
  startLoad,
} from "../../lib/inspector/state.js";
export type { InspectorLoadState, InspectorSourceView } from "../../lib/inspector/state.js";
