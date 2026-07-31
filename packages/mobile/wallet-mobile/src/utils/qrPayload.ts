// The QR link build/parse helpers live in @obsidion/front-core (core/handshake/connectLink); this
// path re-exports them so mobile imports stay stable.
export {
  HANDSHAKE_LINK_HOST,
  buildHandshakeLink,
  parseConnectLink,
  parseUserTagFromQRPayload,
  qrPayloadDisplayLabel,
} from "@obsidion/front-core"
