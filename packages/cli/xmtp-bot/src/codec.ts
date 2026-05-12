/**
 * Re-export of the SDK's `AztecSendTransferCodec` so callers in the CLI
 * have a single import surface and so a future Node-side wrapper (if the
 * `ContentCodec` interface ever diverges between `@xmtp/node-sdk` and
 * `@obsidion/sdk`'s host SDK) can land here without touching call sites.
 */
export {
  AztecSendTransferCodec,
  AztecSendTransferContentTypeId,
} from "@obsidion/sdk"
