/**
 * Web glue for split links (shared-pot paylinks): the same ClaimFPC-sponsored (gasless) rail
 * as the direct/email flavors — every split leg rides a NO_FROM FPC batch via the sponsored
 * split methods on `PaylinkService`. This module supplies the web inputs (sponsor context,
 * master secret, amount parsing, activity rows) and the fragment round-trips.
 */
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { formatUnits } from "viem"
import {
  PaylinkService,
  encodePaylinkInline,
  decodePaylinkInline,
  nextOperationId,
  PaylinkActionEnum,
  type PaylinkParams,
} from "@obsidion/sdk"
import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import type { SplitLinkStatus } from "@obsidion/core/types"
import { parseEscrowAmount } from "@obsidion/front-core"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { getConfig } from "../../config/env"
import { maybeRefuelFpc } from "../fees/fpcRefuel"
import { claimSponsorContext, noteSubscribed } from "../onboarding/accountSetup"
import {
  failPaylinkRow,
  finishPaylinkRow,
  redeemPendingDeposits,
  startPaylinkRow,
  type SponsoredPaylinkDeps,
} from "./sponsoredPaylink"
import type { CreateStage, PaymentLink } from "./types"

export type SplitLinkDeps = SponsoredPaylinkDeps

function service(deps: SplitLinkDeps): PaylinkService {
  return new PaylinkService(
    deps.wallet,
    deps.account,
    deps.tokenService,
    deps.contractService,
    undefined,
    deps.teeSigner,
  )
}

function decimals(): number {
  return tokenDecimalsForNetwork(getConfig().network)
}

/** Decode a split fragment, failing loudly on any other flavor. */
export function decodeSplitFragment(fragment: string): PaylinkParams {
  const params = decodePaylinkInline(fragment)
  if (params.paylinkType !== "paylinkSplit" || !params.members?.length) {
    throw new Error("not a split link")
  }
  return params
}

/** The connected account's roster index, or -1 when the viewer is not a member. */
export function splitMemberIndex(params: PaylinkParams, account: { toString(): string }): number {
  const me = account.toString()
  return (params.members ?? []).findIndex((m) => m.toString() === me)
}

async function requireMasterSecret() {
  const masterSecret = await getAuthService().getSecretKey()
  if (!masterSecret) throw new Error("wallet is locked — unlock before creating a split link")
  return masterSecret
}

/**
 * Create a split link (setup tx), then seed the pot with the creator's first contribution
 * when `seedAmountDisplay` is set (a second, separate tx — the pot works fine without it).
 */
export async function createSplitLink(
  deps: SplitLinkDeps,
  members: AztecAddress[],
  threshold: number,
  expiryDays: number,
  seedAmountDisplay?: string,
  onStage?: (stage: CreateStage) => void,
): Promise<PaymentLink> {
  onStage?.("building")
  const svc = service(deps)
  const masterSecret = await requireMasterSecret()
  const block = await deps.wallet.node.getBlock("latest" as never)
  if (!block) throw new Error("no L2 block — is the node running?")
  const expiresAt = block.header.globalVariables.timestamp + BigInt(expiryDays) * 86400n

  const sponsor = await claimSponsorContext(deps)
  onStage?.("proving")
  const params = await svc.createSponsoredSplitLink(
    {
      members,
      threshold,
      expiresAt,
      token: deps.tokenService.tokenAddress,
      masterSecret,
    },
    sponsor,
    { operationId: nextOperationId("paylink-create") },
  )
  if (sponsor.subscribe) noteSubscribed(deps.account, sponsor.fpcAddress)
  maybeRefuelFpc(deps)

  let seededHuman = 0
  if (seedAmountDisplay) {
    const { human } = await fundSplitLinkWeb(deps, params, seedAmountDisplay, svc)
    seededHuman = human
  }

  onStage?.("submitting")
  const fragment = encodePaylinkInline(params)
  return {
    url: `${location.origin}/link#${fragment}`,
    fragment,
    amount: seededHuman.toString(),
    status: "unclaimed",
    flavor: "split",
  }
}

/** Contribute to the pot (any member, any amount, repeatable). Records a PAY activity row. */
export async function fundSplitLinkWeb(
  deps: SplitLinkDeps,
  paramsOrFragment: PaylinkParams | string,
  amountDisplay: string,
  reuseService?: PaylinkService,
): Promise<{ txHash: string; human: number }> {
  const params =
    typeof paramsOrFragment === "string" ? decodeSplitFragment(paramsOrFragment) : paramsOrFragment
  const svc = reuseService ?? service(deps)
  const { atomic, human } = parseEscrowAmount(amountDisplay, decimals())
  // Parked L1 funding deposits are claimed lazily by the first spend — same rail as the
  // direct-link create.
  await redeemPendingDeposits(deps)

  const queueId = await startPaylinkRow(deps, svc, "paylink-create", PaylinkActionEnum.PAY, human, {
    flavor: "split",
  })
  try {
    const sponsor = await claimSponsorContext(deps)
    const txHash = await svc.fundSponsoredSplitLink(params, atomic, sponsor, {
      operationId: nextOperationId("paylink-create"),
    })
    if (sponsor.subscribe) noteSubscribed(deps.account, sponsor.fpcAddress)
    maybeRefuelFpc(deps)
    await finishPaylinkRow(queueId, txHash, { payToEmailSecret: params.secret.toString() })
    return { txHash, human }
  } catch (e) {
    failPaylinkRow(queueId, e)
    throw e
  }
}

/**
 * Advance a payout proposal. `amounts` is one atomic value per member, roster order, summing
 * to the pot. Modes: "sign" records the caller's signature; "sign-and-execute" signs and, once
 * that signature has mined, executes the payout (the threshold-th signer's path); "execute"
 * runs the payout on already-mined signatures (e.g. the caller signed earlier and quorum
 * arrived since — signing again would revert on the per-proposal nullifier).
 */
export async function signSplitPayout(
  deps: SplitLinkDeps,
  fragment: string,
  amounts: bigint[],
  mode: "sign" | "sign-and-execute" | "execute",
): Promise<{ approveTxHash?: string; distributeTxHash?: string }> {
  const params = decodeSplitFragment(fragment)
  const svc = service(deps)
  let sponsor = await claimSponsorContext(deps)

  let approveTxHash: string | undefined
  if (mode !== "execute") {
    // The sponsored send waits for the receipt, so the signature is mined (and its approval
    // note syncable) before a follow-up distribute pops it.
    approveTxHash = await svc.approveSponsoredSplit(params, amounts, sponsor, {
      operationId: nextOperationId("send"),
    })
    // The first sponsored tx batches the ClaimFPC subscribe; a follow-up tx repeating it
    // collides on the subscription nullifier — mark it and rebuild the context.
    if (sponsor.subscribe) {
      noteSubscribed(deps.account, sponsor.fpcAddress)
      sponsor = await claimSponsorContext(deps)
    }
  }

  if (mode === "sign") return { approveTxHash }

  const distributeTxHash = await svc.distributeSponsoredSplit(params, amounts, sponsor, {
    operationId: nextOperationId("send"),
  })
  return { approveTxHash, distributeTxHash }
}

/** Pull the caller's decided payout share. Records a CLAIM activity row. */
export async function claimSplitPayoutWeb(
  deps: SplitLinkDeps,
  fragment: string,
  amountHuman: number,
): Promise<string> {
  const params = decodeSplitFragment(fragment)
  const svc = service(deps)
  const queueId = await startPaylinkRow(
    deps,
    svc,
    "paylink-claim",
    PaylinkActionEnum.CLAIM,
    amountHuman,
    { flavor: "split" },
  )
  try {
    const sponsor = await claimSponsorContext(deps)
    const txHash = await svc.claimSponsoredSplitPayout(params, sponsor, {
      operationId: nextOperationId("paylink-claim"),
    })
    if (sponsor.subscribe) noteSubscribed(deps.account, sponsor.fpcAddress)
    await finishPaylinkRow(queueId, txHash)
    return txHash
  } catch (e) {
    failPaylinkRow(queueId, e)
    throw e
  }
}

/** Reclaim the caller's own contributions after expiry. Records a CLAIM_BACK activity row. */
export async function reclaimSplitWeb(
  deps: SplitLinkDeps,
  fragment: string,
  amountHuman: number,
): Promise<string> {
  const params = decodeSplitFragment(fragment)
  const svc = service(deps)
  const queueId = await startPaylinkRow(
    deps,
    svc,
    "paylink-refund",
    PaylinkActionEnum.CLAIM_BACK,
    amountHuman,
    { flavor: "split" },
  )
  try {
    const sponsor = await claimSponsorContext(deps)
    const txHash = await svc.refundSponsoredSplitLink(params, sponsor, {
      operationId: nextOperationId("paylink-refund"),
    })
    if (sponsor.subscribe) noteSubscribed(deps.account, sponsor.fpcAddress)
    await finishPaylinkRow(queueId, txHash)
    return txHash
  } catch (e) {
    failPaylinkRow(queueId, e)
    throw e
  }
}

/** Full on-chain view of the link for the /link screen. */
export async function splitLinkStatus(
  deps: SplitLinkDeps,
  fragment: string,
): Promise<{ params: PaylinkParams; status: SplitLinkStatus }> {
  const params = decodeSplitFragment(fragment)
  const status = await service(deps).getSplitLinkStatus(params)
  return { params, status }
}

export function formatSplitAmount(atomic: bigint): string {
  return formatUnits(atomic, decimals())
}
