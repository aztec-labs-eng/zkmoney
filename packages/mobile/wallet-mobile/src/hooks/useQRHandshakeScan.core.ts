// The scan core lives in @obsidion/front-core (core/handshake/scanCore); this path re-exports it
// so mobile imports stay stable.
export {
  ERR_INVALID,
  ERR_TAG_MISMATCH,
  ERR_SCAN_IN_FLIGHT,
  buildScannedContact,
  isSupportedConnectVersion,
  matchesRegistry,
  navigateIdFor,
  recordFromResolvedTag,
  runQRHandshakeScan,
  withReentrancyGuard,
  type QRHandshakeScanDeps,
  type QRHandshakeScanResult,
  type ReentrancyGuard,
  type RegistryMatch,
} from "@obsidion/front-core"
