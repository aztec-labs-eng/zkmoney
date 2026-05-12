export {
  deriveXmtpSigner,
  deriveEvmAddress,
  signEip191,
  XMTP_SIGNING_DOMAIN_SEPARATOR,
  type XmtpSignerMaterial,
} from "./xmtpCrypto.js"

export {
  AztecSendTransferCodec,
  AztecSendTransferContentTypeId,
} from "./AztecSendTransferCodec.js"

export {
  AztecSendTransferContentSchema,
  CodecDecodeError,
  OFFCHAIN_EVENT_CIPHERTEXT_LEN,
  type AztecSendTransferContent,
} from "./types.js"

export {
  buildAztecSendTransfer,
  type BuildAztecSendTransferArgs,
} from "./buildAztecSendTransfer.js"

export {
  fromTransferEventMessage,
  toTransferEventMessage,
  type EncodedOffchainEvent,
} from "./offchainEventMapping.js"

