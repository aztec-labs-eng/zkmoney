/**
 * Composes the two independent legs a ClaimFPC-sponsored batch may carry.
 *
 * They are orthogonal, and each is answered by the chain rather than by local state:
 *
 *   - ACCOUNT SETUP — is the L2 account initialized? Per account, `getIsInitialized()`.
 *   - SUBSCRIPTION  — does the user hold a subscription note in THIS ClaimFPC? Per (instance,
 *     account), `has_subscription`. Notes live in the deployed contract's storage, so a redeployed
 *     FPC leaves every existing user unsubscribed at once.
 *
 * Either, both or neither can be outstanding: a fresh claim needs both; an account that
 * self-initialized through the sponsorFPC rail (contact send) needs only the subscription; an FPC
 * redeploy leaves long-initialized accounts needing only the subscription.
 *
 * The eligibility witness that mints a subscription is not a third fact — it derives from the L1
 * name claim plus the device master key, and `recoverNameClaim` rebuilds it from the Registry's
 * `NameClaimed` log whenever the local cache is missing.
 */
import { createPublicClient, type Hex, type PublicClient } from "viem"
import {
  createOxideL1Reader,
  deriveBootstrapKey,
  NameClaimStore,
  type NameClaimRecord,
} from "@obsidion/front-core"
import {
  hasClaimFpcSubscription,
  readNameClaimLog,
  type ClaimSubscribeContext,
  type ObsidionAccount,
  type ObsidionWallet,
} from "@obsidion/sdk"
import type { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { ContractArtifact } from "@aztec/stdlib/abi"
import { l1Transport, type WebWalletConfig } from "../../config/env"
import { getOxideTuple, requireTupleField } from "../../config/oxideTuple"
import { preflightFpcTopUp } from "../fpc/fpcTopUp"
import { loadWalletIdentity } from "../identity/walletIdentity"
import {
  buildClaimSubscribeWitness,
  collectOnboardingKeys,
  setupPubkeyHalves,
} from "./oxideOnboarding"

export interface SponsorLegDeps {
  wallet: ObsidionWallet
  account: ObsidionAccount
  config: WebWalletConfig
  fpcAddress: AztecAddress
  fpcArtifact: ContractArtifact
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

// One utility call per (account, FPC), not per transaction. Keying on the FPC address is what makes
// a redeploy re-ask instead of trusting an answer about a contract that no longer serves us.
const subscriptionChecks = new Map<string, Promise<boolean>>()

const subscriptionKey = (account: ObsidionAccount, fpcAddress: AztecAddress) =>
  `${account.getAddress().toString()}|${fpcAddress.toString()}`

/** True when this account has no subscription note in the ClaimFPC instance currently deployed. */
export async function needsSubscription(deps: SponsorLegDeps): Promise<boolean> {
  const key = subscriptionKey(deps.account, deps.fpcAddress)
  const cached = subscriptionChecks.get(key)
  if (cached) return cached
  const check = hasClaimFpcSubscription(
    deps.wallet,
    deps.fpcAddress,
    deps.fpcArtifact,
    deps.account.getAddress(),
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

/** Record a landed subscribe so the next batch on this FPC rides `sponsor` without re-reading. */
export function noteSubscribed(account: ObsidionAccount, fpcAddress: AztecAddress): void {
  subscriptionChecks.set(subscriptionKey(account, fpcAddress), Promise.resolve(false))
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
  const accountFactory = requireTupleField(tuple, "accountFactory") as Hex
  const registry = requireTupleField(tuple, "registry") as Hex
  const publicClient = createPublicClient({ transport: l1Transport(config) }) as PublicClient
  const l1 = createOxideL1Reader(publicClient)

  const oxideAccount = await l1.predictAccountAddress(
    accountFactory,
    deriveBootstrapKey(secretKey).address,
  )
  const log = await readNameClaimLog(publicClient, registry, oxideAccount)
  if (!log) return null

  const record: NameClaimRecord = {
    address,
    handle: loadWalletIdentity()?.handle ?? "",
    nameHash: log.nameHash,
    signature: log.signature,
    nonce: log.nonce,
    deadline: log.deadline,
  }
  await NameClaimStore.get().put(record)
  return record
}

/**
 * The subscribe leg for this batch, or undefined when the account is already subscribed to the live
 * ClaimFPC (or never claimed a name). Requires the unlocked wallet: the witness carries a binding
 * signature derived from the MSK, minted fresh here — no extra user assertion, the flow's own
 * covers the batch.
 */
export async function subscribeContext(
  deps: SponsorLegDeps,
): Promise<ClaimSubscribeContext | undefined> {
  // Every sponsored batch passes through here, so this is the sponsored-op preflight seat for the
  // FPC funding pipeline (oxide's fpc_funding.md): fire-and-forget, never blocks or fails the
  // user's op, internally debounced.
  preflightFpcTopUp(deps)

  if (!(await needsSubscription(deps))) return undefined

  const address = deps.account.getAddress().toString()
  const keys = await collectOnboardingKeys(deps.account)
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
  return (await accountNeedsInit(deps.account))
    ? { claim, setupPubkey: setupPubkeyHalves(keys.pubkeyHex) }
    : { claim }
}
