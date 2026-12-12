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
/** The Vault constructor values of one program version. A Vault's address depends on all of them. */
const programVersion = z.strictObject({
  registry: aztecAddress,
  settlementAccount: aztecAddress,
  rateCap: units,
  userChangeDelay: seconds,
  exitDelay: seconds,
  perTxnCap: units,
  perDayCap: units,
})

export const cardProgramFeature = defineFeature({
  id: "cardProgram",
  schema: z.strictObject({
    /**
     * The earlier program versions, newest first. The top-level values are the current version. The
     * wallet looks for a Vault under each version, so a program change does not hide a Vault that an
     * earlier version deployed.
     */
    previous: z.array(programVersion).max(8).optional(),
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
  }),
})
