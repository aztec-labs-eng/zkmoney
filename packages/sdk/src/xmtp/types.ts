import { z } from "zod"
import { MAX_TAG_LENGTH } from "@obsidion/core/constants"
import { metaRequestId, TRANSFER_MEMO_MAX_BYTES } from "../services/token/transferMeta.js"

export const CONNECT_BACK_UUID_MAX_LEN = 128

export const CONNECT_BACK_TAG_MAX_LEN = MAX_TAG_LENGTH
export const CONNECT_BACK_TAG_REGEX = /^[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?$/

export const ConnectBackContentSchema = z.object({
  version: z.number().int().min(1).max(255),

  uuid: z.string().min(1).max(CONNECT_BACK_UUID_MAX_LEN),

  tag: z.string().min(1).max(CONNECT_BACK_TAG_MAX_LEN).regex(CONNECT_BACK_TAG_REGEX).optional(),
})

export type ConnectBackContent = z.infer<typeof ConnectBackContentSchema>

const PaymentRequestIdSchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{64}$/)
  .refine((id) => metaRequestId(id) !== undefined, "requestId must be a nonzero BN254 field")

export const PAYMENT_REQUEST_NOTE_MAX_LEN = TRANSFER_MEMO_MAX_BYTES

const PAYMENT_REQUEST_TOKEN_MAX_LEN = 66

const PAYMENT_REQUEST_NETWORK_ID_MAX_LEN = 66

const U128_MAX = (1n << 128n) - 1n

const AmountAtomicSchema = z
  .string()
  .regex(/^[0-9]+$/)
  .refine((v) => /^[0-9]{1,39}$/.test(v) && BigInt(v) <= U128_MAX, "amountAtomic must fit a u128")

const NetworkIdSchema = z.string().min(1).max(PAYMENT_REQUEST_NETWORK_ID_MAX_LEN)

const PaymentRequestAnnouncementSchema = z.object({
  kind: z.literal("request"),
  requestId: PaymentRequestIdSchema,
  requesterTag: z.string().min(1).max(MAX_TAG_LENGTH),
  amountAtomic: AmountAtomicSchema,
  token: z
    .string()
    .regex(/^0x[0-9a-fA-F]+$/)
    .min(4)
    .max(PAYMENT_REQUEST_TOKEN_MAX_LEN),
  tokenSymbol: z.string().max(16).optional(),
  decimals: z.number().int().min(0).max(36),
  networkId: NetworkIdSchema,
  note: z.string().max(PAYMENT_REQUEST_NOTE_MAX_LEN).optional(),
  expiresAt: z.number().int().nonnegative().optional(),
  splitShare: z.boolean().optional(),
})

export const AztecPaymentRequestContentSchema = z.discriminatedUnion("kind", [
  PaymentRequestAnnouncementSchema,
  z.object({
    kind: z.literal("request-declined"),
    requestId: PaymentRequestIdSchema,
    networkId: NetworkIdSchema,
  }),
  z.object({
    kind: z.literal("request-paid-another-way"),
    requestId: PaymentRequestIdSchema,
    networkId: NetworkIdSchema,
    method: z.number().int().min(1).max(255),
  }),
  z.object({
    kind: z.literal("request-deposit-address"),
    requestId: PaymentRequestIdSchema,
    networkId: NetworkIdSchema,
    sipaAddress: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  }),
])

export type AztecPaymentRequestContent = z.infer<typeof AztecPaymentRequestContentSchema>

export class CodecDecodeError extends Error {
  constructor(message: string, public readonly cause?: unknown) {
    super(message)
    this.name = "CodecDecodeError"
  }
}
