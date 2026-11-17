// The claim of a paylink into the signed-in account (docs/mobile/README.md, "Claiming a link").
import {
  chooseClaimRail,
  claimFailure,
  createLinkClaimer,
  type ClaimFailure,
  type ClaimOperation,
  type LinkClaimerDeps,
} from "@obsidion/front-core"
import type { ClaimSponsorContext, PaylinkParams, PaylinkService } from "@obsidion/sdk"
import type { LinkClaimRefusal, Sent } from "../protocol"
import { sponsorshipFailure } from "./payments"

export interface LinkClaimDeps
  extends Omit<LinkClaimerDeps, "paylinks" | "sponsor" | "landed" | "gate"> {
  paylinks(): Promise<PaylinkService>
  /** The ClaimFPC a batch of the account's rides on the registered rail, as a payment's does. */
  sponsor(): Promise<ClaimSponsorContext>
  /**
   * A claim's batch landed on `sponsor`: notes the subscribe it carried, and the refuel check its
   * ClaimFPC is owed, as the web wallet's sponsored claim does.
   */
  sponsorMined(sponsor: ClaimSponsorContext): void
  /**
   * The link's own voucher, when its escrow still holds one, on the voucher rail: the claim then
   * pays itself with it. Undefined for a link without one, or a deployment with no such rail.
   */
  voucher(params: PaylinkParams): Promise<ClaimSponsorContext | undefined>
}

/** What the node took of a claim. `landed` settles once it is in a block, and rejects if it failed. */
export type ClaimSent = Sent & { landed: Promise<void> }

export interface LinkClaims {
  /**
   * Claims the link `fragment` names as the operation `op`, once `gate` allows it. Answers when the
   * claim's record holds its hash, which the claim saves before the node takes it.
   */
  claimLink(fragment: string, op: ClaimOperation, gate: () => Promise<void>): Promise<ClaimSent>
}

const REFUSALS: Record<ClaimFailure, LinkClaimRefusal> = {
  claimed: "paylink.claimed",
  windowClosed: "paylink.windowClosed",
  notClaimableYet: "paylink.notClaimableYet",
}

/** The code the app words a claim's failure by, when the link itself refused it. */
export const claimRefusal = (e: unknown): LinkClaimRefusal | undefined => {
  const failure = claimFailure(e)
  return failure && REFUSALS[failure]
}

export function openLinkClaims(deps: LinkClaimDeps): LinkClaims {
  const { operations } = deps.links

  /** The hash the operation's record holds, once it does. `stop` ends the watch. */
  const hashOf = (operationId: string) => {
    let stop = () => {}
    const saved = new Promise<string>((resolve) => {
      const check = () => {
        const record = operations.view.get().records.find((r) => r.operationId === operationId)
        if (record?.txHash) resolve(record.txHash)
      }
      stop = operations.view.subscribe(check)
      check()
    })
    return { saved, stop }
  }

  return {
    async claimLink(fragment, op, gate) {
      const claimer = createLinkClaimer({
        ...deps,
        paylinks: await deps.paylinks(),
        sponsor: (params) =>
          chooseClaimRail({ registered: deps.sponsor, voucher: deps.voucher }, params, false),
        landed: (sponsor) => deps.sponsorMined(sponsor),
        gate,
      })
      const hash = hashOf(op.operationId)
      const landed = claimer.claim(op, fragment).finally(hash.stop)
      try {
        const txHash = await Promise.race([hash.saved, landed])
        return { txHash, landed: landed.then(() => undefined) }
      } catch (e) {
        throw sponsorshipFailure(e)
      }
    },
  }
}
