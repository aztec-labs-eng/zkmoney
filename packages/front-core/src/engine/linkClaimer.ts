/**
 * The claim of a paylink into the account, run as one Operation: it reads the escrow's note, pays
 * the batch through the ClaimFPC rail the front names, saves the hash before the node takes the
 * transaction, and marks this device's link claimed when the account made it.
 */
import type { ContractFunctionInteraction } from "@aztec-labs/aztec.js/contracts"
import { DEFAULT_CONTRACTS, tokenDecimalsForNetwork, type Network } from "@obsidion/core/constants"
import {
  ClaimBatchFullError,
  decodePaylinkInline,
  type ClaimSponsorContext,
  type ContractService,
  type ObsidionAccount,
  type ObsidionWallet,
  type PaylinkClaimWithdraw,
  type PaylinkNoteView,
  type PaylinkParams,
  type PaylinkService,
  type TokenService,
} from "@obsidion/sdk"
import { formatUnits } from "viem"
import {
  isPaylinkAlreadySpentRevert,
  isPaylinkWindowNotOpenRevert,
  isPaylinkWindowRevert,
} from "../core/services/paylink/refundRevert"
import { trackSubmission, TxInFlightError } from "../core/services/transactions/trackSubmission"
import { readPaylinkNote } from "../hooks/readPaylinkNote"
import type { deadline } from "../utils/withTimeout"
import type { Write } from "./database"
import { bestEffort, WalletError } from "./errors"
import {
  linkSummary,
  markLinkClaimed,
  payout,
  writing,
  type LinkStores,
  type PayoutDeps,
} from "./linkRecords"
import type { OperationEvent } from "./operationTransition"
import type { ProvingProgress } from "./prover"
import type { ReadonlyStore } from "./store"

/** What the claim does with the Operation it runs as. */
export interface ClaimOperation {
  operationId: string
  /** Renames the operation once the claim has read the link's amount. */
  describe(summary: string): void
  /** Saves what the claim's row shows: the operation is the transfer's record. */
  transfer(transfer: Extract<OperationEvent, { type: "transfer" }>["transfer"]): Promise<void>
}

/** The ClaimFPC rail that pays a claim's batch, and the link's voucher rail when that pays instead. */
export interface ClaimRail {
  sponsor: ClaimSponsorContext
  voucherRail: ClaimSponsorContext | undefined
}

/** The front's reads a claim's rail is chosen from. */
export interface ClaimRailReads {
  /** The account's own `registered` rail; rejects when the account cannot ride it. */
  registered(): Promise<ClaimSponsorContext>
  /**
   * The link's own voucher rail, while its escrow still holds the voucher. Undefined only when a
   * read that succeeded found none; a read that failed rejects.
   */
  voucher(params: PaylinkParams): Promise<ClaimSponsorContext | undefined>
}

/**
 * Who pays for the claim of `params`. A registered account rides its own rail, as every sponsored
 * flow does. The voucher the creator gifted the link is for an account that has no rail yet: the one
 * fresh from signup, whose claim it also funds (`fundRegistration`), or one whose name has not
 * reached L2. A funding claim with no voucher left cannot proceed: the burn needs the escrow to pay.
 * A voucher that could not be read decides nothing: the read's error comes back to retry on, and
 * only a read that succeeded can call the voucher spent.
 */
export async function chooseClaimRail(
  reads: ClaimRailReads,
  params: PaylinkParams,
  fundRegistration: boolean,
): Promise<ClaimRail> {
  if (fundRegistration) {
    const voucherRail = await reads.voucher(params)
    if (!voucherRail)
      throw new WalletError(
        "paylink.voucherSpent",
        "this link's voucher is spent, so it cannot pay for the account",
      )
    return { sponsor: voucherRail, voucherRail }
  }
  try {
    return { sponsor: await reads.registered(), voucherRail: undefined }
  } catch (err) {
    const voucherRail = await reads.voucher(params)
    if (!voucherRail) throw err
    return { sponsor: voucherRail, voucherRail }
  }
}

/**
 * What a claim's batch carries besides the claim, which the front that asks for it prepares: the
 * web wallet's registration burn, and the broadcast of the address that burn pays.
 */
export interface ClaimRider {
  /** The burn the batch adds. */
  withdraw: PaylinkClaimWithdraw
  /** Calls that ride the batch unsigned by the enclave. */
  broadcasts?: ContractFunctionInteraction[]
  /** The batch has no room for `broadcasts`: they go out alone, and the claim sends without them. */
  alone(): Promise<void>
  /** Saves the claim's hash on the rider's own records, in the write that saves it on the operation. */
  stamp(txHash: string, w: Write): Promise<void>
  /** After a failed send: the hash of a batch that went out anyway, or null when none did. */
  recover(err: unknown): Promise<string | null>
  /** The batch landed. */
  landed(txHash: string): Promise<void>
}

/** What a claim runs with: the account it pays into, its services and stores, and the front's ports. */
export interface LinkClaimerDeps {
  wallet: ObsidionWallet
  /** The account the claim pays: the escrow's note goes to it. */
  account: ObsidionAccount
  tokenService: TokenService
  contractService: ContractService
  /** The paylink service the claim reads the note and proves through. */
  paylinks: PaylinkService
  /** What pays the claim of `params`. */
  sponsor(params: PaylinkParams): Promise<ClaimRail>
  /** A claim on `sponsor` landed: the front's own bookkeeping, such as a subscription it carried. */
  landed(sponsor: ClaimSponsorContext): void
  /** The stores the claim's operation and this device's link write to. */
  links: LinkStores
  /** The page prover's stages, which tell a claim that reached the node from one that did not. */
  progress: ReadonlyStore<ProvingProgress>
  network: Network
  now: () => number
  /**
   * Refuses the claim before it reads or proves anything, such as while the account must upgrade
   * or a backup passkey moves its balance: the action verdict, read when the claim runs.
   */
  gate?(): Promise<void>
}

/** The cap on a claim's preparation: its reads before it sends anything. */
export type ClaimPreparation = ReturnType<typeof deadline>

export interface ClaimHooks {
  /** Caps the claim's reads; the claim clears it before it sends. */
  prepare?: ClaimPreparation
  onStage?: (stage: "proving" | "submitting") => void
  /** The claimer-bound zkJWT proof an email-locked link needs. */
  zkProof?: { vkey: string[]; proof: string[]; public_inputs: string[] }
  /** What rides the claim's batch, read under `prepare` once the note is read; none for a plain claim. */
  rider?(params: PaylinkParams, note: PaylinkNoteView | undefined): Promise<ClaimRider | undefined>
  /** The claim landed; `amount` is the note's, when it was read. */
  onClaimed?(params: PaylinkParams, amount: bigint | undefined): void
}

/** Claims paylinks into one account. */
export interface LinkClaimer {
  /** Claims the link `fragment` names as the operation `op`; resolves to the claim's tx hash. */
  claim(op: ClaimOperation, fragment: string, hooks?: ClaimHooks): Promise<string>
}

/** Why a claim failed, in the terms a screen words it. */
export type ClaimFailure = "notClaimableYet" | "windowClosed" | "claimed"

/**
 * What a failed claim tells its screen: the window has not opened yet, it has closed, or another
 * claim or the creator's refund spent the link first. Undefined for any other failure.
 */
export function claimFailure(error: unknown): ClaimFailure | undefined {
  if (isPaylinkWindowNotOpenRevert(error)) return "notClaimableYet"
  // Expired at the window's end: waiting won't reopen it.
  if (isPaylinkWindowRevert(error)) return "windowClosed"
  if (isPaylinkAlreadySpentRevert(error)) return "claimed"
  return undefined
}

const UNCAPPED: ClaimPreparation = { within: (step) => step, clear: () => undefined }

/**
 * The note a claim reads before its proof. A note the link was not made for is the link's claim's
 * final failure, so the claim's payload goes on before the refusal throws.
 */
export async function claimNote(
  op: Pick<ClaimOperation, "transfer">,
  deps: PayoutDeps,
  params: PaylinkParams,
  read: Promise<PaylinkNoteView | undefined>,
): Promise<PaylinkNoteView | undefined> {
  try {
    return await read
  } catch (e) {
    if (e instanceof WalletError && e.code === "paylink.termsMismatch")
      await op.transfer(await payout(deps, "paylink-claim", params, undefined))
    throw e
  }
}

/**
 * The sponsored claim of a paylink into `deps.account`. An email-locked link also needs the
 * claimer-bound zkJWT proof (`hooks.zkProof`); its claim enqueues a public `assert_valid` view on
 * the OidcKeyRegistry, so that contract is registered in the PXE first.
 */
export function createLinkClaimer(deps: LinkClaimerDeps): LinkClaimer {
  return {
    async claim(op, fragment, { prepare = UNCAPPED, onStage, zkProof, rider, onClaimed } = {}) {
      await deps.gate?.()
      const svc = deps.paylinks
      const params = decodePaylinkInline(fragment)
      const isEmail = params.paylinkType === DEFAULT_CONTRACTS.paylinkEmail
      if (isEmail && !zkProof) {
        throw new WalletError(
          "unknown",
          "This link is locked to an email — sign in first to prove ownership",
        )
      }
      // The operation's row is up already; the note read fills it in. The payload names the link, so
      // every failure after it, the voucher's refusal included, is the link's claim's.
      const note = await claimNote(op, deps, params, prepare.within(readPaylinkNote(svc, params)))
      const decimals = tokenDecimalsForNetwork(deps.network)
      op.describe(linkSummary(note && formatUnits(note.amount, decimals)))
      const { operationId } = op
      await op.transfer(
        await payout(
          deps,
          "paylink-claim",
          params,
          note && { atomic: note.amount, human: Number(formatUnits(note.amount, decimals)) },
        ),
      )
      const [{ sponsor, voucherRail }] = await prepare.within(
        Promise.all([
          deps.sponsor(params),
          isEmail
            ? deps.contractService.registerContractWithName(DEFAULT_CONTRACTS.oidcKeyRegistry)
            : undefined,
        ]),
      )
      onStage?.("proving")
      let txHash: string
      const submission = trackSubmission(deps.progress, operationId)
      try {
        const riding = await rider?.(params, note)
        // What follows sends, and is never cut short.
        prepare.clear()
        const send = (broadcasts?: ContractFunctionInteraction[]) =>
          svc.claimSponsoredPaylink(params, sponsor, {
            operationId,
            // The claim's operation and what rides it hold the hash, in one write, before the node
            // takes it.
            onTxHash: async (hash) => {
              await writing(deps.links, async (w) => {
                const sent = await deps.links.operations.apply(
                  operationId,
                  { type: "sent", txHash: hash },
                  w,
                )
                if (!sent)
                  throw new WalletError("invariant", "paylink claim: no record for its hash")
                await riding?.stamp(hash, w)
              })
            },
            ...(isEmail ? { zkProof } : {}),
            ...(voucherRail
              ? {
                  voucher: {
                    railId: voucherRail.railId,
                    // Same-batch SIPA burn when this claim is paying for a pending registration.
                    ...(riding ? { withdraw: riding.withdraw } : {}),
                  },
                }
              : riding
              ? { withdraw: riding.withdraw }
              : {}),
            ...(broadcasts ? { broadcasts } : {}),
          })
        try {
          try {
            txHash = await send(riding?.broadcasts)
          } catch (err) {
            if (!riding?.broadcasts || !(err instanceof ClaimBatchFullError)) throw err
            // A batch with no room for the broadcast: it goes first, on its own, and the burn after.
            await riding.alone()
            txHash = await send()
          }
        } catch (err) {
          // A batch that went out is a claim that went out: the rider's record keeps its hash, and
          // the chain settles both.
          const broadcast = riding ? await riding.recover(err) : null
          if (!broadcast) throw err
          throw new TxInFlightError(broadcast, err)
        }
        await riding?.landed(txHash)
        deps.landed(sponsor)
        onStage?.("submitting")
        await bestEffort(
          "unknown",
          markLinkClaimed(deps.links, params, deps.account.getAddress().toString(), deps.now()),
        )
      } catch (e) {
        if (e instanceof TxInFlightError) throw e
        const inFlight = await submission.survived(deps.wallet.node)
        throw inFlight ? new TxInFlightError(inFlight, e) : e
      } finally {
        submission.stop()
      }
      onClaimed?.(params, note?.amount)
      return txHash
    },
  }
}
