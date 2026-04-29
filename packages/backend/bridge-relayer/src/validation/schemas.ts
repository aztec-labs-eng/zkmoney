import { z } from "zod"

// ── Primitives ────────────────────────────────────────────────────────────────

/**
 * Any 0x-prefixed hex string of one or more hex characters.
 * Covers L2 tx hashes where exact length may vary.
 */
const hexStringSchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]+$/, "Must be a 0x-prefixed hex string")

/**
 * Exactly 32 bytes: 0x + 64 hex characters.
 * Used for salts, hashes, secrets, and stealth tags.
 */
const bytes32HexSchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{64}$/, "Must be a 0x-prefixed 32-byte hex string (0x + 64 hex chars)")

/**
 * Ethereum address: exactly 0x + 40 hex characters (case-insensitive).
 */
const ethAddressSchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/, "Must be a valid Ethereum address (0x + 40 hex chars)")

/**
 * A string that can be parsed to a BigInt without throwing.
 * Accepts decimal strings as well as 0x-prefixed hex strings.
 */
const bigintStringSchema = z
  .string()
  .refine(
    (val) => {
      try {
        BigInt(val)
        return true
      } catch {
        return false
      }
    },
    { message: "Must be a string parseable to bigint (decimal or 0x-prefixed hex)" },
  )

// ── Request schemas ───────────────────────────────────────────────────────────

/**
 * POST /sweep request body.
 *
 * Validates the seven parameters consumed by the sweep handler before they
 * reach the service layer. Extra fields are stripped by Zod's default
 * object parsing (strip mode).
 */
export const sweepRequestSchema = z.object({
  /** CREATE2 deployment salt used to derive the stealth deposit address */
  create2Salt: bytes32HexSchema,
  /** Recipient hash from the stealth deposit scheme */
  recipientHash: bytes32HexSchema,
  /** L1 refund address for failed sweeps (Ethereum address) */
  refundAddress: ethAddressSchema,
  /** L2 Aztec recipient address as a string */
  recipient: z
    .string()
    .regex(/^0x[0-9a-fA-F]{64}$/, "recipient must be a valid Aztec address (0x + 64 hex chars)"),
  /** Per-deposit salt for stealth verification (ECDH-derived, 0x-prefixed hex) */
  salt: hexStringSchema,
  /** Stealth tag */
  stealthTag: bytes32HexSchema,
  /** Deposit nonce — string parseable to bigint (default "0" if omitted) */
  nonce: bigintStringSchema.optional().default("0"),
})

/**
 * POST /withdraw request body.
 *
 * Validates the four parameters consumed by the withdraw handler.
 */
export const withdrawRequestSchema = z.object({
  /** L2 block number containing the exit_to_l1_private tx (positive integer) */
  blockNumber: z
    .number()
    .int("blockNumber must be an integer")
    .positive("blockNumber must be positive"),
  /** Amount to withdraw — string parseable to bigint */
  amount: bigintStringSchema,
  /** L1 recipient address (Ethereum address) */
  recipient: ethAddressSchema,
  /** L2 claim transaction hash */
  l2TxHash: hexStringSchema,
})

// ── Inferred types ────────────────────────────────────────────────────────────

export type SweepRequest = z.infer<typeof sweepRequestSchema>
export type WithdrawRequest = z.infer<typeof withdrawRequestSchema>
