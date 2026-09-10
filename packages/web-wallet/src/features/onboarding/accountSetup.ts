/**
 * Composes the two independent legs a ClaimFPC-sponsored batch may carry.
 *
 * They are orthogonal, and each is answered by the chain rather than by local state:
 *
 *   - ACCOUNT SETUP — is the L2 account initialized? Per account, `getIsInitialized()`.
 *   - SUBSCRIPTION  — does the user hold a subscription note for THIS RAIL of THIS ClaimFPC? Per
 *     (instance, rail, account), `has_subscription`. Notes live in the deployed contract's storage
 *     and name their rail, so a redeployed FPC leaves every existing user unsubscribed at once, and
 *     riding one rail says nothing about another.
 *
 * Either, both or neither can be outstanding: a fresh claim needs both; an account that
 * self-initialized through the sponsorFPC rail (contact send) needs only the subscription; an FPC
 * redeploy leaves long-initialized accounts needing only the subscription.
 *
 * The eligibility witness that mints a subscription is not a third fact either — the rail's gate
 * says which one it takes, and both are recoverable from public L1 data plus the device master key.
 * A NameClaim gate takes the L1 claim, rebuilt from the Registry's `NameClaimed` log whenever the
 * local cache is missing; a registration gate takes the NamePortal's L1->L2 message, found by
 * scanning the Inbox (`registrationRail.ts`).
 */
import type { Hex } from "viem"
import {
  createOxideL1Reader,
  deriveBootstrapKey,
  NameClaimStore,
  resolveOxideAccountFactory,
  type NameClaimRecord,
} from "@obsidion/front-core"
import {
  ContractService,
  hasClaimFpcSubscription,
  loadClaimFpcPolicy,
  loadClaimFpcPolicyForTargets,
  claimFpcAdapter,
  registerSponsorFpc,
  resolveDeployedVersion,
  type ClaimFpcGateWitness,
  type ClaimFpcRailPolicy,
  type ClaimSponsorContext,
  type ClaimSubscribeContext,
  type ObsidionAccount,
  type ObsidionWallet,
  type SupportedContractVersion,
} from "@obsidion/sdk"
import { CURRENT_INTERFACE_IDS } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import type { ContractArtifact } from "@aztec/stdlib/abi"
import { getConfig, type WebWalletConfig } from "../../config/env"
import { getOxideTuple, l1PublicClient, requireTupleField } from "../../config/oxideTuple"
import { loadWalletIdentity } from "../identity/walletIdentity"
import {
  buildClaimSubscribeWitness,
  collectOnboardingKeys,
  setupPubkeyHalves,
  type OnboardingKeys,
} from "./oxideOnboarding"
import { railCarriesAccountSetup } from "./rails"
import { registrationGateWitness, RegistrationPendingError } from "./registrationRail"
import { cacheNameClaimFromLog } from "./webRegistration"

export interface SponsorLegDeps {
  wallet: ObsidionWallet
  account: ObsidionAccount
  config: WebWalletConfig
  readTuple: () => Promise<OxideEnvTuple>
  fpcAddress: AztecAddress
  fpcArtifact: ContractArtifact
  interfaceId?: string
  /** The rail whose subscription this leg is about — its gate decides the witness minted here. */
  rail: ClaimFpcRailPolicy
}

export interface ClaimSponsorRailDeps {
  wallet: ObsidionWallet
  contractService: ContractService
}

export interface ClaimSponsorDeps extends ClaimSponsorRailDeps {
  account: ObsidionAccount
}

export interface ClaimSponsorRailOptions {
  /**
   * The deployment generation this batch runs against. It both selects that generation's ClaimFPC
   * and is the tuple that FPC's gate reads, so one caller choice sets both. Omit for the current
   * deployment.
   */
  tuple?: OxideEnvTuple
}

/**
 * ClaimFPC coordinates for one declared rail, with the FPC registered in this PXE and no subscribe
 * leg: what a batch whose user is not an account needs (a paylink's escrow spending its voucher).
 * `railName` is one of the names in `rails.ts`; the deployment's manifest decides which `rail_id`
 * and gate that is. Every shipped network carries a ClaimFPC (deploys fail closed without it), so
 * the address is asserted.
 */
// A deployed class never changes, so one node read per FPC address serves the session.
const fpcVersions = new Map<string, Promise<SupportedContractVersion>>()

/** The generation the FPC at `address` runs; a retired one keeps its own artifact and call shape. */
function deployedFpcVersion(
  wallet: ObsidionWallet,
  address: AztecAddress,
): Promise<SupportedContractVersion> {
  const key = address.toString()
  let pending = fpcVersions.get(key)
  if (!pending) {
    pending = resolveDeployedVersion("claimFpc", wallet.node, address).then((version) => {
      if (!version.supported) {
        throw new Error(
          `ClaimFPC at ${key} runs a class this build cannot serve (${version.reason})`,
        )
      }
      return version
    })
    pending.catch(() => fpcVersions.delete(key))
    fpcVersions.set(key, pending)
  }
  return pending
}

export async function claimSponsorRail(
  deps: ClaimSponsorRailDeps,
  railName: string,
  opts: ClaimSponsorRailOptions = {},
): Promise<{ sponsor: ClaimSponsorContext; rail: ClaimFpcRailPolicy }> {
  // Sequential, not parallel: the artifact fetch is anchored to the resolved address, so it cannot
  // start until the rail read has produced one.
  const { rail, fpcAddress } = opts.tuple
    ? await loadClaimFpcPolicyForTargets(deps.contractService, railName, [
        AztecAddress.fromStringUnsafe(opts.tuple.l2Token),
      ])
    : await loadClaimFpcPolicy(deps.contractService, railName)
  const address = fpcAddress!
  const version = await deployedFpcVersion(deps.wallet, address)
  const artifact = await version.loadArtifact()
  // Registration leads every read of the FPC. `has_subscription` is a utility call on it, and a
  // PXE that holds neither the instance nor the class throws instead of answering — which the read
  // takes for "unsubscribed", replaying the rail's one-per-identity nullifier. Registration is
  // guarded: a PXE that already holds both pays two store reads, not the class hashing.
  const fpcArtifact = await registerSponsorFpc(deps.wallet, {
    fpcAddress: address,
    fpcArtifact: artifact,
    interfaceId: version.interfaceId,
    railId: rail.railId,
    gate: rail.gate,
    policy: rail.policy,
  })
  return {
    sponsor: {
      fpcAddress: address,
      fpcArtifact,
      interfaceId: version.interfaceId,
      railId: rail.railId,
      gate: rail.gate,
      policy: rail.policy,
    },
    rail,
  }
}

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
  const config = getConfig()
  if (opts.tuple && rail.gate !== "registration") {
    throw new Error(
      `the ${railName} rail of deployment ${opts.tuple.version} gates on ${rail.gate}, and this ` +
        "wallet can only satisfy that gate on the current deployment",
    )
  }
  return {
    ...sponsor,
    subscribe: await subscribeContext({
      wallet: deps.wallet,
      account: deps.account,
      config,
      readTuple: async () => opts.tuple ?? (await getOxideTuple(config)),
      fpcAddress: sponsor.fpcAddress,
      fpcArtifact: sponsor.fpcArtifact,
      interfaceId: sponsor.interfaceId,
      rail,
    }),
  }
}

// Initialization is terminal, so only a confirmed "initialized" is held; "needs init" re-asks
// (the setup tx flips it) and a failed read is never pinned.
const initializedAccounts = new Set<string>()

/** True while the L2 account contract still has to be initialized in-tx. */
export async function accountNeedsInit(account: ObsidionAccount): Promise<boolean> {
  const key = account.getAddress().toString()
  if (initializedAccounts.has(key)) return false
  try {
    const initialized = await account.getIsInitialized()
    if (initialized) initializedAccounts.add(key)
    return !initialized
  } catch {
    // Assume initialized: batching a setup call onto an already-initialized account reverts the
    // whole tx, while a genuinely uninitialized account fails loudly and retries.
    return false
  }
}

// One utility call per (account, FPC, rail), not per transaction. Keying on the FPC address is what
// makes a redeploy re-ask instead of trusting an answer about a contract that no longer serves us;
// keying on the rail is what keeps one rail's answer from standing in for another's.
const subscriptionChecks = new Map<string, Promise<boolean>>()

const subscriptionKey = (account: ObsidionAccount, fpcAddress: AztecAddress, railId: number) =>
  `${account.getAddress().toString()}|${fpcAddress.toString()}|${railId}`

/** True when this account has no subscription note for this rail of the live ClaimFPC. */
async function needsSubscription(deps: SponsorLegDeps): Promise<boolean> {
  const key = subscriptionKey(deps.account, deps.fpcAddress, deps.rail.railId)
  const cached = subscriptionChecks.get(key)
  if (cached) return cached
  const check = hasClaimFpcSubscription(
    deps.wallet,
    deps.fpcAddress,
    deps.fpcArtifact,
    deps.account.getAddress(),
    deps.rail.railId,
    deps.interfaceId,
  )
    .then((has) => !has)
    // A failed read must not downgrade to `sponsor` against an FPC that would reject it: assume a
    // subscribe is needed and let the tx be the judge.
    .catch(() => true)
  subscriptionChecks.set(key, check)
  // Only "subscribed" is worth holding on to. A pending subscribe is transient, so drop that answer
  // and re-read next time rather than pinning the wallet to it.
  void check.then((needs) => {
    if (needs) subscriptionChecks.delete(key)
  })
  return check
}

/** Record a landed subscribe so the next batch on this rail rides `sponsor` without re-reading. */
export function noteSubscribed(
  account: ObsidionAccount,
  fpcAddress: AztecAddress,
  railId: number,
): void {
  subscriptionChecks.set(subscriptionKey(account, fpcAddress, railId), Promise.resolve(false))
}

/**
 * Rebuild the claim artifacts from L1: the MSK's bootstrap key CREATE2-predicts the OxideAccount,
 * and the Registry logged the domain-owner authorization against it. Null when this device's
 * account never claimed a name — no subscription is possible, and the caller pays its own fees.
 */
async function recoverNameClaim(
  secretKey: Parameters<typeof deriveBootstrapKey>[0],
  address: string,
  config: WebWalletConfig,
): Promise<NameClaimRecord | null> {
  const tuple = await getOxideTuple(config)
  const accountFactory = resolveOxideAccountFactory({ tuple })
  const registry = requireTupleField(tuple, "registry") as Hex
  const publicClient = l1PublicClient(config)

  const oxideAccount = await createOxideL1Reader(publicClient).predictAccountAddress(
    accountFactory,
    deriveBootstrapKey(secretKey).address,
  )
  return cacheNameClaimFromLog(publicClient, registry, {
    account: oxideAccount,
    tag: loadWalletIdentity()?.handle ?? "",
    l2Address: address,
  })
}

/**
 * The subscribe leg for this batch, or undefined when the account already holds this rail's
 * subscription (or holds no witness the rail's gate accepts). Requires the unlocked wallet: both
 * gates' witnesses carry a binding signature derived from the MSK, minted fresh here — no extra
 * user assertion, the flow's own covers the batch.
 */
export async function subscribeContext(
  deps: SponsorLegDeps,
): Promise<ClaimSubscribeContext | undefined> {
  if (!claimFpcAdapter(deps.interfaceId ?? CURRENT_INTERFACE_IDS.claimFpc).subscribes)
    return undefined
  if (!(await needsSubscription(deps))) return undefined

  const keys = await collectOnboardingKeys(deps.account)
  const gate = await gateWitness(deps, keys)
  if (!gate) return undefined

  const setup = railCarriesAccountSetup(deps.rail.name) && (await accountNeedsInit(deps.account))
  return {
    gate,
    ...(setup ? { setupPubkey: setupPubkeyHalves(keys.pubkeyHex) } : {}),
  }
}

/**
 * The witness this rail's gate consumes, or undefined when this device holds none. A registration
 * gate whose message has not reached the rollup throws: the batch cannot be built yet, and riding
 * `sponsor` without a note would only be refused on chain.
 */
async function gateWitness(
  deps: SponsorLegDeps,
  keys: OnboardingKeys,
): Promise<ClaimFpcGateWitness | undefined> {
  if (deps.rail.gate === "registration") {
    const found = await registrationGateWitness(deps, keys)
    if ("pending" in found) throw new RegistrationPendingError(found)
    return found.gate
  }
  // A rail with no gate is never subscribed: its note arrives by `gift_voucher`, and every batch
  // on it rides `sponsor`.
  if (deps.rail.gate === "none") return undefined

  const address = deps.account.getAddress().toString()
  const record =
    (await NameClaimStore.get().get(address)) ??
    (await recoverNameClaim(keys.secretKey, address, deps.config))
  if (!record) return undefined

  const claim = await buildClaimSubscribeWitness(
    record.handle,
    keys,
    { signature: record.signature as Hex, nonce: record.nonce, deadline: record.deadline },
    deps.config,
    record.nameHash as Hex | undefined,
  )
  return { kind: "nameClaim", ...claim }
}
