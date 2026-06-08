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
  ConnectBackCodec,
  ConnectBackContentTypeId,
} from "./ConnectBackCodec.js"

export {
  AztecSendTransferContentSchema,
  CodecDecodeError,
  OFFCHAIN_EVENT_CIPHERTEXT_LEN,
  ConnectBackContentSchema,
  CONNECT_BACK_UUID_MAX_LEN,
  type AztecSendTransferContent,
  type ConnectBackContent,
} from "./types.js"

export {
  buildAztecSendTransfer,
  type BuildAztecSendTransferArgs,
} from "./buildAztecSendTransfer.js"

export {
  buildConnectBack,
  CONNECT_BACK_VERSION,
  type BuildConnectBackArgs,
} from "./buildConnectBack.js"

export {
  fromTransferEventMessage,
  toTransferEventMessage,
  type EncodedOffchainEvent,
} from "./offchainEventMapping.js"

