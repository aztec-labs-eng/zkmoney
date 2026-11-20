/**
 * The ClaimFPC an account's batch rides on one declared rail, and the subscribe leg it may carry.
 *
 * The eligibility witness that mints a subscription is recoverable from public L1 data plus the
 * device master key, and the rail's gate says which one it takes. A NameClaim gate takes the L1
 * claim, rebuilt from the Registry's `NameClaimed` log whenever the local cache is missing; a
 * registration gate takes the NamePortal's L1->L2 message, and `registeredRailSponsor` picks the
 * instance that message can gate.
 */
import { WalletError } from "@obsidion/core/errors"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import {
  claimSponsorRail as sponsorRailAt,
  type ClaimFpcRailPolicy,
  type ClaimSponsorContext,
  type ClaimSubscribeContext,
  type ContractService,
  type ObsidionAccount,
  type ObsidionWallet,
} from "@obsidion/sdk"
import type { Address, Hex, PublicClient } from "viem"
import type { NameClaimRecord, NameClaims } from "../../engine/account/nameClaims"
import { buildClaimSubscribeWitness } from "../../oxide/metadataMigrationBinding"
import { deriveBootstrapKey } from "../../oxide/oxideAccountKeys"
import { createOxideL1Reader, resolveOxideAccountFactory } from "../../oxide/oxideRegistrationDeps"
import { requireTupleField } from "../../oxide/oxideTupleField"
import { cacheNameClaimFromLog } from "../registration/registrationDetection"
import { registeredRailSponsor, type RegisteredRailDeps } from "./registeredRail"
import { subscribedPayer, withPayer } from "./subscriptions"

export interface ClaimSponsorRailDeps {
  wallet: ObsidionWallet
  contractService: ContractService
}

export interface ClaimSponsorRailOptions {
  /**
   * The deployment this batch operates on: it names the token the rail must pay for and the ClaimFPC
   * the batch asks for. It does not say which account the user owns. Omit for the current
   * deployment.
   */
  tuple?: OxideEnvTuple
}

/**
 * ClaimFPC coordinates for one declared rail, with the FPC registered in this PXE and no subscribe
 * leg: what a batch whose user is not an account needs (a paylink's escrow spending its voucher).
 * `railName` is one of the names in `rails.ts`; the deployment's manifest decides which `rail_id`
 * and gate that is. A named deployment rides the ClaimFPC its `fpcBeneficiary` names.
 */
export const claimSponsorRail = (
  deps: ClaimSponsorRailDeps,
  railName: string,
  opts: ClaimSponsorRailOptions = {},
): Promise<{ sponsor: ClaimSponsorContext; rail: ClaimFpcRailPolicy }> =>
  sponsorRailAt(
    deps.wallet,
    deps.contractService,
    railName,
    opts.tuple && requireTupleField(opts.tuple, "fpcBeneficiary"),
  )

/** What an account's batch reads to ride a rail of either gate. */
export interface AccountRailDeps extends RegisteredRailDeps {
  /** The current deployment. */
  tuple(): Promise<OxideEnvTuple>
  /** The L1 client the Registry's `NameClaimed` log is read through. */
  l1Client(): PublicClient
  /** The session's NameClaims: a saved one is read first, and one rebuilt from L1 is saved. */
  nameClaims: Pick<NameClaims, "get" | "put">
  /** The session's tag, filed with a NameClaim rebuilt from L1. */
  tag(): string | undefined
}

/**
 * `claimSponsorRail` plus the subscribe leg: the shared preamble of every sponsored flow an account
 * drives (send, paylink, withdraw, SIPA broadcast). A pinned deployment's rail must gate on
 * registration: this wallet can only satisfy another gate on the current deployment.
 */
export async function accountRailSponsor(
  deps: AccountRailDeps,
  railName: string,
  opts: ClaimSponsorRailOptions = {},
): Promise<ClaimSponsorContext> {
  const { sponsor, rail } = await claimSponsorRail(deps, railName, opts)
  if (opts.tuple && rail.gate !== "registration") {
    throw new WalletError(
      "config.invalid",
      `the ${railName} rail of deployment ${opts.tuple.version} gates on ${rail.gate}, and this ` +
        "wallet can only satisfy that gate on the current deployment",
    )
  }
  const accounts = await deps.accounts(sponsor)
  if (rail.gate === "registration") {
    return registeredRailSponsor(deps, { sponsor, rail, railName, tuple: opts.tuple, accounts })
  }
  const holder = await subscribedPayer(deps, sponsor, accounts)
  if (holder) return withPayer(sponsor, holder, accounts.acting)
  return { ...sponsor, subscribe: await subscribeLeg(deps, rail, accounts.acting) }
}

/**
 * The leg for an account read as holding no note, or undefined when this device holds no witness
 * for the rail's gate. The registration gate is not built here: its witness decides which
 * generation's ClaimFPC the batch rides, so `registeredRailSponsor` owns it.
 */
async function subscribeLeg(
  deps: AccountRailDeps,
  rail: ClaimFpcRailPolicy,
  account: ObsidionAccount,
): Promise<ClaimSubscribeContext | undefined> {
  const { secretKey } = await deps.keys(account)
  // A rail with no gate is never subscribed: its note arrives by `gift_voucher`, and every batch
  // on it rides `sponsor`.
  if (rail.gate === "none") return undefined

  const address = account.getAddress().toString()
  const tag = deps.tag() ?? ""
  const record =
    (await deps.nameClaims.get(address)) ??
    (await recoverNameClaim(deps, secretKey, { address, tag }))
  if (!record) return undefined

  const claim = await buildClaimSubscribeWitness(
    record.handle,
    { account, secretKey },
    { signature: record.signature as Hex, nonce: record.nonce, deadline: record.deadline },
    await deps.tuple(),
    record.nameHash as Hex | undefined,
  )
  return { gate: { kind: "nameClaim", ...claim } }
}

/**
 * Rebuild the claim artifacts from L1: the MSK's bootstrap key CREATE2-predicts the OxideAccount,
 * and the Registry logged the domain-owner authorization against it. Null when this device's
 * account never claimed a name — no subscription is possible, and the caller pays its own fees.
 */
async function recoverNameClaim(
  deps: AccountRailDeps,
  secretKey: Fr,
  { address, tag }: { address: string; tag: string },
): Promise<NameClaimRecord | null> {
  const tuple = await deps.tuple()
  const accountFactory = resolveOxideAccountFactory({ tuple })
  const registry = requireTupleField(tuple, "registry") as Address
  const publicClient = deps.l1Client()

  const oxideAccount = await createOxideL1Reader(publicClient).predictAccountAddress(
    accountFactory,
    deriveBootstrapKey(secretKey).address,
  )
  return cacheNameClaimFromLog(deps.nameClaims, publicClient, registry, {
    account: oxideAccount,
    tag,
    l2Address: address,
  })
}
