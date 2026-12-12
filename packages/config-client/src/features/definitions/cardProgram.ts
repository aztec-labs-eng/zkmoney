import { z } from "zod"
import { httpUrl } from "../../fields.js"
import { defineFeature } from "../define.js"

/** An Aztec address: 32 bytes as 0x-hex. */
const aztecAddress = z
  .string()
  .regex(/^0x[0-9a-fA-F]{64}$/, "expected 32-byte 0x-hex Aztec address")
/** A token amount in base units, as a decimal string. */
const units = z.string().regex(/^[0-9]{1,38}$/, "expected a decimal amount of base units")
/** Seconds. */
const seconds = z.int().positive()

/**
 * The Card System program the wallet's card tab binds to. Each value but `cardApiUrl` and
 * `operatorAccount` is a Vault constructor argument, so it is part of every Vault address, and the
 * Card System accepts only a Vault whose arguments match its own program.
 */
export const cardProgramFeature = defineFeature({
  id: "cardProgram",
  schema: z.strictObject({
    cardApiUrl: httpUrl,
    /** The Program Registry, which names the settlement operator and the co-signer key. */
    registry: aztecAddress,
    /** The only destination of a Vault's `settle`. */
    settlementAccount: aztecAddress,
    /** The settlement operator account: the PXE reads the Vault's notes it sends. */
    operatorAccount: aztecAddress,
    /** Most that `settle` moves per UTC day, in token base units. */
    rateCap: units,
    /** Seconds between a direct Vault change and its effect. */
    userChangeDelay: seconds,
    /** Seconds between an independent withdrawal request and its payout. */
    exitDelay: seconds,
    /** Default per-transaction and per-day caps, in token base units. */
    perTxnCap: units,
    perDayCap: units,
    /**
     * `"test"`: the Card System runs an in-memory L2 for a test environment, so the wallet calls
     * its dev routes (at `simUrl`) in place of the chain. Absent: the Aztec chain.
     */
    l2: z.literal("test").optional(),
    /** The test environment's dev routes (`card-sim`). */
    simUrl: httpUrl.optional(),
  }),
})
