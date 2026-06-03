/**
 * Validation schema for `POST /register-address`.
 *
 * The client sends a thin payload; the gateway re-derives every sweep field from
 * the nonce, so the only client-trusted inputs are the tag, the nonce, the
 * claimed address (re-derive must match it), the bound rollupId, the timestamp,
 * and the signature.
 */

import { z } from "zod"

import { TAG_REGEX, ETH_ADDRESS_REGEX } from "./shared.js"

/** 65-byte r||s||v signature, 0x-prefixed (130 hex chars). */
const SIGNATURE_REGEX = /^0x[0-9a-fA-F]{130}$/

/** Decimal nonce as a string — avoids JSON number-precision loss and matches
 *  the signed preimage (which uses the decimal string form). */
const DECIMAL_STRING_REGEX = /^\d+$/

export const registerAddressBodySchema = z.object({
  tag: z.string().regex(TAG_REGEX, "Invalid tag"),
  addressNonce: z
    .string()
    .regex(DECIMAL_STRING_REGEX, "addressNonce must be a non-negative integer string"),
  depositAddress: z.string().regex(ETH_ADDRESS_REGEX, "Invalid depositAddress"),
  rollupId: z.string().min(1, "rollupId required"),
  timestamp: z.number().int().positive("timestamp must be a positive unix-seconds integer"),
  signature: z.string().regex(SIGNATURE_REGEX, "signature must be 65-byte r||s||v hex"),
})

export type RegisterAddressBody = z.infer<typeof registerAddressBodySchema>
