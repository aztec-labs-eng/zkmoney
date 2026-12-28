/**
 * Signs the deposit receipt that a sign-up's sweep needs before the ClaimFPC pays for it.
 *
 * A sign-up costs nothing until its deposit is swept, but the sweep's relay request locks AZTEC that
 * all users share. So a receipt is signed only for a sweep that runs on L1 now, which takes a deposit,
 * a free name and a NameClaim this service signed. The depositor can still take the deposit back, so
 * the store caps how many receipts are open, and with them what fake sign-ups lock, and gives one
 * name few of them.
 *
 * A receipt names the nonce of the claim, which binds the wallet's L2 address: no other wallet can
 * use it, so the route needs no credential.
 */

import type { DepositReceiptResponse } from "@obsidion/core/types"
import { ISIPAFactoryAbi } from "@obsidion/l1-contracts/artifacts.js"
import {
  decodeRegistrationIntentData,
  decodeRegistrationProofs,
} from "@obsidion/l1-contracts/intent.js"
import { buildDepositReceiptTypedData } from "@obsidion/l1-contracts/name_registry.js"
import { decodeFunctionData, type Address, type Hex } from "viem"

import { HttpError } from "../httpError.js"
import type { OperatorSigner } from "../signers/OperatorSigner.js"
import type { OpenResult, PgDepositReceiptStore } from "./PgDepositReceiptStore.js"

/** How long a receipt can be used for. */
export const RECEIPT_VALIDITY_SECONDS = 3_600
/** A receipt is handed out again while it has this long left, enough to prove and send its use. */
export const RECEIPT_MIN_LEFT_SECONDS = 900
/** An L1 read that failed clears in a block or two. */
const RETRY_AFTER_L1_SEC = 15
/** A place frees when a sign-up lands, within minutes while real ones hold the places. */
const RETRY_AFTER_FULL_SEC = 60

export interface DepositReceiptDeps {
  chainId: bigint
  /** The EIP-712 domain's contract: the NameRegistry, whose domain owner signs. */
  registry: Address
  signer: Pick<OperatorSigner, "signTypedData">
  store: Pick<PgDepositReceiptStore, "open" | "awaitingLanding" | "markLanded">
  /** The latest L1 block's time, in seconds. */
  chainNow: () => Promise<number>
  /** Whether a registration sweep runs on L1 now. */
  sweepRuns: (sweep: Hex) => Promise<boolean>
  nameRegistered: (nameHash: Hex) => Promise<boolean>
}

/** The name a registration sweep claims, and the nonce of the NameClaim it claims it with. */
function readSweep(sweep: Hex): { nameHash: Hex; claimNonce: bigint } {
  try {
    const call = decodeFunctionData({ abi: ISIPAFactoryAbi, data: sweep })
    if (call.functionName === "deployAndSweep") {
      const [, , , , intentData, proofs] = call.args
      return {
        nameHash: decodeRegistrationIntentData(intentData).nameHash,
        claimNonce: decodeRegistrationProofs(proofs).domainAuth.nonce,
      }
    }
  } catch {
    // Refused below.
  }
  throw new HttpError(400, "not the calldata of a registration sweep")
}

/** `read`, or a retryable 503 when L1 did not answer. */
async function fromL1<T>(read: Promise<T>): Promise<T> {
  try {
    return await read
  } catch {
    throw new HttpError(503, "L1 endpoint unavailable", { retryAfterSec: RETRY_AFTER_L1_SEC })
  }
}

/** `write`, or a 503 when the database did not answer. */
async function fromStore<T>(write: Promise<T>): Promise<T> {
  try {
    return await write
  } catch {
    throw new HttpError(503, "deposit receipt store unavailable")
  }
}

export class DepositReceiptIssuer {
  constructor(private readonly deps: DepositReceiptDeps) {}

  /** The receipt for `sweep`, the calldata of the registration factory's `deployAndSweep`. */
  async issue(sweep: Hex): Promise<DepositReceiptResponse> {
    const claim = readSweep(sweep)
    const [runs, nowSeconds] = await fromL1(
      Promise.all([this.deps.sweepRuns(sweep), this.deps.chainNow()]),
    )
    if (!runs) {
      throw new HttpError(409, "the sweep does not run on L1", {
        details: { reason: "sweep_reverts" },
      })
    }
    const { validUntil } = await this.open(claim, nowSeconds)
    const signature = await this.deps.signer.signTypedData(
      buildDepositReceiptTypedData({
        chainId: this.deps.chainId,
        nameRegistry: this.deps.registry,
        claimNonce: claim.claimNonce,
        validUntil,
      }),
    )
    return { validUntil: validUntil.toString(), signature }
  }

  /** Records the receipt before it is signed, so every signature counts against the cap. */
  private async open(
    claim: { nameHash: Hex; claimNonce: bigint },
    nowSeconds: number,
  ): Promise<{ validUntil: bigint }> {
    const attempt = (): Promise<OpenResult> =>
      fromStore(
        this.deps.store.open({
          ...claim,
          nowSeconds,
          validitySeconds: RECEIPT_VALIDITY_SECONDS,
          minLeftSeconds: RECEIPT_MIN_LEFT_SECONDS,
        }),
      )
    let result = await attempt()
    if (result.kind === "full" && (await this.closeLanded(nowSeconds))) result = await attempt()
    if (result.kind === "held") {
      throw new HttpError(409, "this name must wait for its next receipt", {
        details: { reason: "receipt_held" },
        retryAfterSec: Number(result.until) - nowSeconds,
      })
    }
    if (result.kind === "full") {
      throw new HttpError(503, "every deposit receipt is taken", {
        details: { reason: "receipts_full" },
        retryAfterSec: RETRY_AFTER_FULL_SEC,
      })
    }
    return result
  }

  /** Closes the receipts of the names that registered since; whether it closed any. */
  private async closeLanded(nowSeconds: number): Promise<boolean> {
    const waiting = await fromStore(this.deps.store.awaitingLanding(nowSeconds))
    const registered = await fromL1(
      Promise.all(waiting.map(({ nameHash }) => this.deps.nameRegistered(nameHash))),
    )
    const landed = waiting.filter((_, i) => registered[i])
    if (landed.length > 0) await fromStore(this.deps.store.markLanded(landed))
    return landed.length > 0
  }
}
