/**
 * Composes the subscribe leg a ClaimFPC-sponsored batch may carry.
 *
 * The eligibility witness that mints a subscription is recoverable from public L1 data plus the
 * device master key, and the rail's gate says which one it takes. A NameClaim gate takes the L1
 * claim, rebuilt from the Registry's `NameClaimed` log whenever the local cache is missing; a
 * registration gate takes the NamePortal's L1->L2 message, and front-core's
 * `registeredRailSponsor` picks the instance that message can gate.
 */
import { WalletError } from "@obsidion/core/errors"
import type { Hex } from "viem"
import {
  createOxideL1Reader,
  deriveBootstrapKey,
  registeredRailSponsor,
  resolveOxideAccountFactory,
  rollupScanFloor,
  subscribedPayer,
  subscriptionKey,
  withPayer,
  type NameClaimRecord,
  type NameClaims,
  type RegisteredRailDeps,
  type SponsorAccounts,
  type SubscriptionDeps,
} from "@obsidion/front-core"
import {
  claimSponsorRail as sponsorRailAt,
  type ClaimFpcGateWitness,
  type ClaimFpcRailPolicy,
  type ClaimSponsorContext,
  type ClaimSubscribeContext,
  type ContractService,
  type ObsidionAccount,
  type ObsidionWallet,
} from "@obsidion/sdk"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { requireTupleField } from "@obsidion/front-core"
import { l1PublicClient } from "../../config/oxideTuple"
import type { PageFacts } from "../../session/pageChain"
import {
  collectOnboardingKeys,
  sessionOwnsAccount,
  type OnboardingKeys,
} from "../../session/account"
import { buildClaimSubscribeWitness } from "./registrationDeps"
import { loadOxideGenerations } from "./oxideGenerations"
import { generationAddresses } from "./generationAddresses"
import { cacheNameClaimFromLog } from "./webRegistration"
import type { Session, SponsorParts } from "../../session/session"

export interface SponsorLegDeps {
  session: ClaimSponsorDeps["session"]
  account: ObsidionAccount
  /** The rail whose subscription this leg is about — its gate decides the witness minted here. */
  rail: ClaimFpcRailPolicy
}

export interface ClaimSponsorRailDeps {
  wallet: ObsidionWallet
  contractService: ContractService
}

export interface ClaimSponsorDeps extends ClaimSponsorRailDeps {
  session: SponsorParts
  account: ObsidionAccount
}

export type SponsorAccountsResolver = (
  deps: ClaimSponsorDeps,
  sponsor: ClaimSponsorContext,
) => Promise<SponsorAccounts>

const accountsFor = (deps: ClaimSponsorDeps, sponsor: ClaimSponsorContext) =>
  deps.session.page.sponsors.accounts(deps, sponsor)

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

/**
 * `claimSponsorRail` plus the subscribe leg (below) — the shared preamble of every sponsored flow
 * an account drives (send, paylink, withdraw, SIPA broadcast).
 */
export async function claimSponsorContext(
  deps: ClaimSponsorDeps,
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
  const accounts = await accountsFor(deps, sponsor)
  if (rail.gate === "registration") {
    return registeredRailSponsor(registeredRail(deps), {
      sponsor,
      rail,
      railName,
      tuple: opts.tuple,
      accounts,
    })
  }
  const holder = await subscribedPayer(subscriptions(deps), sponsor, accounts)
  if (holder) return withPayer(sponsor, holder, accounts.acting)
  return {
    ...sponsor,
    subscribe: await subscribeLeg({ session: deps.session, account: accounts.acting, rail }),
  }
}

/** The session's subscription reads, over the wallet whose PXE answers them. */
const subscriptions = (deps: ClaimSponsorDeps): SubscriptionDeps => ({
  subscriptionChecks: deps.session.subscriptionChecks,
  wallet: deps.wallet,
})

/** What the registered rail reads on this page, for the session's account. */
function registeredRail(deps: ClaimSponsorDeps): RegisteredRailDeps {
  const { session, wallet, contractService } = deps
  const { page } = session
  return {
    ...subscriptions(deps),
    contractService,
    accounts: (sponsor) => accountsFor(deps, sponsor),
    ownsAccount: (account) => sessionOwnsAccount(session, account),
    keys: (account) => collectOnboardingKeys(session, account),
    generations: () => loadOxideGenerations(wallet, contractService, page),
    addressOn: (keys, l2Address) =>
      generationAddresses(page, keys.pubkeyHex)(keys.secretKey, l2Address),
    token: async () => (await page.chain.oxideTuple.read()).l2Token,
    gateChain: () => {
      const publicClient = l1PublicClient(page.config)
      return {
        publicClient,
        portal: page.config.oxideProfile.portal as Hex,
        l1ChainId: page.config.l1ChainId,
        scanFloor: (rollupVersion) => rollupScanFloor(page.chain, publicClient, rollupVersion),
      }
    },
  }
}

type SubscriptionSession = Pick<Session, "subscriptionChecks">

/** Record a landed subscribe so the next batch on this rail rides `sponsor` without re-reading. */
export function noteSubscribed(
  deps: { session: SubscriptionSession; account: ObsidionAccount },
  fpcAddress: AztecAddress,
  railId: number,
): void {
  deps.session.subscriptionChecks.landed(subscriptionKey(deps.account, fpcAddress, railId))
}

/**
 * Rebuild the claim artifacts from L1: the MSK's bootstrap key CREATE2-predicts the OxideAccount,
 * and the Registry logged the domain-owner authorization against it. Null when this device's
 * account never claimed a name — no subscription is possible, and the caller pays its own fees.
 */
async function recoverNameClaim(
  nameClaims: Pick<NameClaims, "put">,
  secretKey: Parameters<typeof deriveBootstrapKey>[0],
  { address, tag }: { address: string; tag: string },
  { config, chain }: PageFacts,
): Promise<NameClaimRecord | null> {
  const tuple = await chain.oxideTuple.read()
  const accountFactory = resolveOxideAccountFactory({ tuple })
  const registry = requireTupleField(tuple, "registry") as Hex
  const publicClient = l1PublicClient(config)

  const oxideAccount = await createOxideL1Reader(publicClient).predictAccountAddress(
    accountFactory,
    deriveBootstrapKey(secretKey).address,
  )
  return cacheNameClaimFromLog(nameClaims, publicClient, registry, {
    account: oxideAccount,
    tag,
    l2Address: address,
  })
}

/** The leg for an account read as holding no note. */
async function subscribeLeg(deps: SponsorLegDeps): Promise<ClaimSubscribeContext | undefined> {
  const keys = await collectOnboardingKeys(deps.session, deps.account)
  const gate = await gateWitness(deps, keys)
  if (!gate) return undefined
  return { gate }
}

/** The NameClaim the session saved for the account, if it holds one. */
export const savedNameClaim = (session: Pick<Session, "nameClaims">, account: ObsidionAccount) =>
  session.nameClaims.get(account.getAddress().toString())

/**
 * The witness this rail's gate consumes, or undefined when this device holds none. The registration
 * gate is not built here: its witness decides which generation's ClaimFPC the batch rides, so
 * `registeredRailSponsor` owns it.
 */
async function gateWitness(
  deps: SponsorLegDeps,
  keys: OnboardingKeys,
): Promise<ClaimFpcGateWitness | undefined> {
  // A rail with no gate is never subscribed: its note arrives by `gift_voucher`, and every batch
  // on it rides `sponsor`.
  if (deps.rail.gate === "none") return undefined

  const address = deps.account.getAddress().toString()
  const { nameClaims, identity } = deps.session
  const tag = identity.get().value?.handle ?? ""
  const record =
    (await savedNameClaim(deps.session, deps.account)) ??
    (await recoverNameClaim(nameClaims, keys.secretKey, { address, tag }, deps.session.page))
  if (!record) return undefined

  const claim = await buildClaimSubscribeWitness(
    record.handle,
    keys,
    { signature: record.signature as Hex, nonce: record.nonce, deadline: record.deadline },
    deps.session.page,
    record.nameHash as Hex | undefined,
  )
  return { kind: "nameClaim", ...claim }
}
