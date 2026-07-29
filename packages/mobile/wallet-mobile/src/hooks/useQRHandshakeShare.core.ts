// The share core lives in @obsidion/front-core (core/handshake/shareCore); this path re-exports it
// so mobile imports stay stable.
export {
  CONNECT_FORMAT_VERSION,
  mintQRHandshakeShare,
  type MintQRHandshakeShareDeps,
} from "@obsidion/front-core"
