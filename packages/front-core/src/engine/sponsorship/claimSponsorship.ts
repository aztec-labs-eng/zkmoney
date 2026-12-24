/**
 * Composes the context a ClaimFPC-sponsored batch rides: its rail, the account whose allowance pays
 * for it, and the subscribe leg that opens the allowance.
 *
 * ALLOWANCE: does the payer hold an allowance note on this rail? Per (rail, account),
 * `has_allowance`, answered by the chain and not by local state. Notes live in the deployed
 * contract's storage and name their rail, so a redeployed FPC leaves every user without one, and a
 * note on one rail says nothing about another.
 *
 * The witness that opens an allowance is no second fact either: the rail's gate says which one it
 * takes, and each rebuilds from public L1 data and the master secret. A NameClaim gate takes the L1
 * claim, read from the Registry's `NameClaimed` log when the local cache has none. A registration
 * gate takes the NamePortal's L1->L2 message, found by scanning the Inbox (`registrationRail.ts`).
 * A migration gate takes the claim and a proof of the bootstrap key.
 */
import { WalletError } from "@obsidion/core/errors"
import type { Hex } from "viem"
import {
  requireVerifiedIdentity,
  resolveOxideIdentity,
  type VerifiedOxideIdentity,
} from "../../oxide/oxideIdentityGeneration"
import { createOxideL1Reader, resolveOxideAccountFactory } from "../../oxide/oxideRegistrationDeps"
import { deriveBootstrapKey } from "../../oxide/oxideAccountKeys"
import { requireTupleField, type RegistrationPage } from "../registration/registrationFacts"
import type { NameClaimRecord } from "../account/nameClaims"
import type { OnboardingKeys } from "../registration/onboardingKeys"
import type { Session } from "../session/session"
import type { SponsorAccounts, SponsorSession } from "./sponsorAccounts"
import type { SubscriptionChecks } from "./subscriptionChecks"
import type { Page } from "../page/page"
import {
  type ContractService,
  hasClaimFpcAllowance,
  loadClaimFpcRail,
  registerSponsorFpc,
  type ClaimFpcConfig,
  type ClaimFpcGateWitness,
  type ClaimFpcRail,
  type ClaimSponsorContext,
  type FpcRefuelTarget,
  type ObsidionAccount,
  type ObsidionWallet,
} from "@obsidion/sdk"
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { nameClaimWitness } from "../registration/registrationAdapters"
import { registrationGateWitness, registrationPendingError } from "./registrationRail"
import { loadOxideGenerations } from "../page/oxideGenerations"
import { generationAddresses } from "../page/generationAddresses"
import { cacheNameClaimFromLog } from "../registration/nameClaimLog"
import { collectOnboardingKeys, sessionOwnsAccount } from "../registration/onboardingKeys"
import { unlockedSessionKeys } from "../registration/registrationResume"

/**
 * What a sponsored batch uses of its session: the page's sponsors name the payer, and the batch owes
 * its FPC a refuel check.
 */
export interface SponsorParts extends Pick<Session, "nameClaims" | "identity"> {
  auth: SponsorSession
  page: Session["page"] & SponsorPage
  subscriptionChecks: SubscriptionChecks
  oweFpcRefuel: (fpc: FpcRefuelTarget) => void
}

/** What a sponsored batch reads of its page: the rail's chain reads and the page's sponsors. */
export interface SponsorPage extends RegistrationPage, Pick<Page, "sponsors"> {}

export interface ClaimSponsorRailDeps {
  wallet: ObsidionWallet
  contractService: ContractService
}

export interface ClaimSponsorDeps extends ClaimSponsorRailDeps {
  session: SponsorParts
  account: ObsidionAccount
}

const accountsFor = (deps: ClaimSponsorDeps, sponsor: ClaimSponsorContext) =>
  deps.session.page.sponsors.accounts(
    { ...deps, holdsSubscription: (account) => holdsSubscription(deps, sponsor, account) },
    sponsor,
  )

const sameAccount = (a: ObsidionAccount, b: ObsidionAccount) =>
  a.getAddress().toString() === b.getAddress().toString()

/** The context with `holder` as its payer; unchanged when the acting account pays itself. */
const withPayer = (
  sponsor: ClaimSponsorContext,
  holder: ObsidionAccount,
  acting: ObsidionAccount,
): ClaimSponsorContext =>
  sameAccount(holder, acting) ? sponsor : { ...sponsor, payer: holder.getAddress() }

/**
 * The ClaimFPC's coordinates for one declared rail, with the FPC registered in this PXE and no
 * subscribe leg: what a batch whose user is not an account needs (a paylink's escrow spending its
 * voucher). `railName` is one of the names in `rails.ts`, and the deployment's config decides
 * which `rail_id` and gate that is. Every shipped network carries a ClaimFPC (deploys fail closed
 * without it), so the address is asserted.
 */
export async function claimSponsorRail(
  deps: ClaimSponsorRailDeps,
  railName: string,
): Promise<{ sponsor: ClaimSponsorContext; rail: ClaimFpcRail }> {
  const { rail, config, fpcAddress } = await loadClaimFpcRail(deps.contractService, railName)
  return { sponsor: await sponsorFor(deps, rail, config, fpcAddress!), rail }
}

/**
 * The ClaimFPC as a batch rides it, registered in this PXE. Registration leads every read of the
 * FPC: `has_allowance` is a utility call on it, and a PXE that holds neither the instance nor the
 * class throws instead of answering. A PXE that already holds both pays two store reads.
 */
async function sponsorFor(
  deps: ClaimSponsorRailDeps,
  rail: ClaimFpcRail,
  config: ClaimFpcConfig,
  fpcAddress: AztecAddress,
): Promise<ClaimSponsorContext> {
  const fpcArtifact = await deps.contractService.getArtifactForContract(
    DEFAULT_CONTRACTS.claimFpc,
    fpcAddress,
  )
  const sponsor = { ...rail, fpcAddress, fpcArtifact, config }
  await registerSponsorFpc(deps.wallet, sponsor)
  return sponsor
}

/**
 * `claimSponsorRail` with the payer and the subscribe leg: the shared preamble of every sponsored
 * flow an account drives. An account of this wallet that holds the rail's note pays. With none, the
 * batch opens the allowance: for the acting account when the session signs for it, else for the
 * session's own account, which then pays. A rotated wallet's previous account opens none, because
 * the rail takes one subscription per identity.
 */
export async function claimSponsorContext(
  deps: ClaimSponsorDeps,
  railName: string,
): Promise<ClaimSponsorContext> {
  const { sponsor, rail } = await claimSponsorRail(deps, railName)
  // A rail with no gate is entered by gift: every batch on it rides `sponsor`.
  if (rail.gate === "none") return sponsor
  const accounts = await accountsFor(deps, sponsor)
  const holder = await subscribedPayer(deps, sponsor, accounts)
  if (holder) return withPayer(sponsor, holder, accounts.acting)

  const opener = await openerKeys(deps, accounts.acting)
  const opens = !sameAccount(opener.account, accounts.acting)
  if (opens && (await holdsSubscription(deps, sponsor, opener.account)))
    return withPayer(sponsor, opener.account, accounts.acting)
  const gate = await gateWitness(deps, rail, opener)
  if (!gate) return sponsor
  return withPayer({ ...sponsor, subscribe: { gate } }, opener.account, accounts.acting)
}

/** The keys of the account a batch opens an allowance for: `acting`'s, else the session's own. */
async function openerKeys(
  deps: ClaimSponsorDeps,
  acting: ObsidionAccount,
): Promise<OnboardingKeys> {
  if (await sessionOwnsAccount(deps.session, acting))
    return collectOnboardingKeys(deps.session, acting)
  const keys = await unlockedSessionKeys(deps.session, deps.wallet)
  if (!keys) throw new WalletError("account.locked", "no session keys to open the allowance")
  return keys
}

/**
 * Which of the batch's accounts holds the rail's note: the payer, else the acting account, else
 * none. A payer whose note is gone does not stand in for the acting account.
 */
async function subscribedPayer(
  deps: ClaimSponsorDeps,
  sponsor: ClaimSponsorContext,
  { payer, acting }: SponsorAccounts,
): Promise<ObsidionAccount | undefined> {
  if (await holdsSubscription(deps, sponsor, payer)) return payer
  if (sameAccount(payer, acting)) return undefined
  return (await holdsSubscription(deps, sponsor, acting)) ? acting : undefined
}

// One utility call per (account, FPC, rail), not per transaction. The FPC address in the key makes
// a redeploy ask again, and the rail keeps one rail's answer from standing in for another's.
const subscriptionKey = (account: AztecAddress, fpcAddress: AztecAddress, railId: number) =>
  `${account.toString()}|${fpcAddress.toString()}|${railId}`

type SubscriptionSession = Pick<SponsorParts, "subscriptionChecks">

type AllowanceSponsor = Pick<ClaimSponsorContext, "fpcAddress" | "fpcArtifact" | "railId">

/** Whether `account` holds the rail's allowance note on the instance `sponsor` names. */
export async function holdsSubscription(
  deps: { session: SubscriptionSession; wallet: ObsidionWallet },
  sponsor: AllowanceSponsor,
  account: ObsidionAccount,
): Promise<boolean> {
  const user = account.getAddress()
  const key = subscriptionKey(user, sponsor.fpcAddress, sponsor.railId)
  const check = { toString: () => key, read: () => readAllowanceHeld(deps.wallet, sponsor, user) }
  return deps.session.subscriptionChecks.held(check).read()
}

/**
 * `has_allowance` for one account, at the chain head: a subscribe may have landed in the last
 * block. A failed read throws, because neither answer is safe to guess: "none" subscribes again,
 * which replays the rail's one-per-identity nullifier, and "held" rides a note the FPC may not
 * hold.
 */
async function readAllowanceHeld(
  wallet: ObsidionWallet,
  sponsor: AllowanceSponsor,
  user: AztecAddress,
): Promise<boolean> {
  try {
    const { value } = await wallet.atAnchor(
      () =>
        hasClaimFpcAllowance(wallet, sponsor.fpcAddress, sponsor.fpcArtifact, user, sponsor.railId),
      { fresh: true },
    )
    return value
  } catch (cause) {
    throw new WalletError("sponsorship.unconfirmed", undefined, { cause })
  }
}

/** Records that `sponsor`'s subscribe landed, so the next batch on the rail asks nothing. */
export function noteSubscribed(
  deps: { session: SubscriptionSession; account: ObsidionAccount },
  sponsor: Pick<ClaimSponsorContext, "fpcAddress" | "railId" | "payer">,
): void {
  const opener = sponsor.payer ?? deps.account.getAddress()
  deps.session.subscriptionChecks.landed(
    subscriptionKey(opener, sponsor.fpcAddress, sponsor.railId),
  )
}

/** The NameClaim the session saved for the account, if it holds one. */
export const savedNameClaim = (session: Pick<Session, "nameClaims">, account: ObsidionAccount) =>
  session.nameClaims.get(account.getAddress().toString())

/**
 * The claim the Registry logged for the account of `keys`' bootstrap key, from the session's cache
 * or else from L1. Undefined when that account never claimed a name.
 */
async function nameClaimOf(
  deps: ClaimSponsorDeps,
  keys: OnboardingKeys,
): Promise<{ claim: NameClaimRecord; oxideAccount: Hex } | undefined> {
  const { nameClaims, identity, page } = deps.session
  const tuple = await page.chain.oxideTuple.read()
  const publicClient = page.chain.l1Client()
  const oxideAccount = await createOxideL1Reader(publicClient).predictAccountAddress(
    resolveOxideAccountFactory({ tuple }),
    deriveBootstrapKey(keys.secretKey).address,
  )
  const claim =
    (await savedNameClaim(deps.session, keys.account)) ??
    (await cacheNameClaimFromLog(
      nameClaims,
      publicClient,
      requireTupleField(tuple, "registry") as Hex,
      {
        account: oxideAccount,
        tag: identity.get().value?.handle ?? "",
        l2Address: keys.account.getAddress().toString(),
      },
    ))
  return claim ? { claim, oxideAccount } : undefined
}

/**
 * The witness the rail's gate takes for the account of `keys`. Undefined when this wallet holds
 * none: the batch then rides the rail without a subscribe, and the chain refuses it. A
 * registration whose message has not reached the rollup throws `registration.pending`.
 */
async function gateWitness(
  deps: ClaimSponsorDeps,
  rail: ClaimFpcRail,
  keys: OnboardingKeys,
): Promise<ClaimFpcGateWitness | undefined> {
  if (rail.gate === "none") return undefined
  if (rail.gate === "registration") {
    const identity = await verifiedIdentityFor(deps, keys)
    const found = await registrationGateWitness(
      { wallet: deps.wallet, page: deps.session.page, identity },
      keys,
    )
    if ("gate" in found) return found.gate
    throw registrationPendingError(found)
  }
  // The upgrade's own session opens a migration rail.
  if (rail.gate !== "nameClaim") return undefined
  const held = await nameClaimOf(deps, keys)
  if (!held) return undefined
  const witness = await nameClaimWitness(keys, held.claim, held.oxideAccount, deps.session.page)
  return witness && { kind: "nameClaim", ...witness }
}

/**
 * The L1 account this wallet's key owns and the name it holds, across every generation the
 * deployment still publishes. A factory roll moves the account a key predicts, so the account of an
 * existing user sits under the factory of the generation they registered under. A name this device
 * cannot attribute throws rather than reading as "no account": adopting it and registering over it
 * both lose the account. Read fresh per batch, so a name that lands during the session is seen. A
 * name whose record names another address is this page running an account the wallet has moved
 * past (a backup passkey added elsewhere): the words say so and ask for a reload.
 */
async function verifiedIdentityFor(
  deps: ClaimSponsorDeps,
  keys: OnboardingKeys,
): Promise<VerifiedOxideIdentity | undefined> {
  const l2Address = keys.account.getAddress().toString()
  const { page } = deps.session
  const generations = await loadOxideGenerations(deps.wallet, deps.contractService, page)
  const outcome = await resolveOxideIdentity(
    generations,
    deriveBootstrapKey(keys.secretKey).address,
    l2Address,
    generationAddresses(page, keys.pubkeyHex)(keys.secretKey, l2Address),
  )
  try {
    return requireVerifiedIdentity(outcome)
  } catch (err) {
    if (err instanceof WalletError && err.code === "identity.unverified")
      throw new WalletError("account.outdated", err.detail, { cause: err })
    throw err
  }
}
