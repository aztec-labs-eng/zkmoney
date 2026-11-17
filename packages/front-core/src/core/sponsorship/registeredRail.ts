/**
 * The ClaimFPC a registered account's batch rides on a rail gated by registration, and the subscribe
 * leg it carries when the account holds no note yet. The gate's witness is the NamePortal's L1->L2
 * message, found by scanning the Inbox (`registrationGate.ts`); it is recoverable from public L1
 * data plus the device master key, so nothing about it is stored.
 */
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  claimFpcCatalogAddresses,
  claimFpcPolicySponsorsAnyCall,
  claimSponsorRail,
  KIND_BY_ADDRESS,
  type ClaimFpcRailPolicy,
  type ClaimSponsorContext,
  type ContractService,
  type ObsidionAccount,
} from "@obsidion/sdk"
import { deriveBootstrapKey } from "../../oxide/oxideAccountKeys"
import {
  requireVerifiedIdentity,
  resolveOxideIdentity,
  UnverifiedOxideIdentityError,
  type IdentityGeneration,
  type L2AddressOn,
  type OxideIdentityDeps,
  type VerifiedOxideIdentity,
} from "../../oxide/oxideIdentityGeneration"
import {
  registrationGateWitness,
  RegistrationPendingError,
  type RegistrationGateChain,
  type RegistrationPending,
} from "../../oxide/registrationGate"
import {
  subscribedPayer,
  withPayer,
  type SponsorAccounts,
  type SubscriptionDeps,
} from "./subscriptions"

/** The session's key material for an account: its master secret and its passkey's public key. */
export interface RegisteredRailKeys {
  secretKey: Fr
  /** 0x-prefixed 64-byte (x‖y) passkey R1 pubkey. */
  pubkeyHex: string
}

/** What a registered rail reads: the chain, the session's keys and who pays a batch. */
export interface RegisteredRailDeps extends SubscriptionDeps {
  contractService: ContractService
  /** The payer and acting account of the batch's account on `sponsor`'s instance. */
  accounts(sponsor: ClaimSponsorContext): Promise<SponsorAccounts>
  /** Whether the session's keys sign for `account`; false for a rotated wallet's previous account. */
  ownsAccount(account: ObsidionAccount): Promise<boolean>
  /** The session's keys for `account`; refused when they do not sign for it. */
  keys(account: ObsidionAccount): Promise<RegisteredRailKeys>
  /** Every ClaimFPC generation the deployment still publishes, with the L1 reads that verify one. */
  generations(): Promise<OxideIdentityDeps>
  /** The account's address on each retired rollup, where another Aztec generation derives another. */
  addressOn?(keys: RegisteredRailKeys, l2Address: string): L2AddressOn
  /** The current deployment's token. */
  token(): Promise<string>
  gateChain(): RegistrationGateChain
}

/** A batch's rail as `claimSponsorRail` loaded it, and the accounts it names on that instance. */
export interface RegisteredRailContext {
  sponsor: ClaimSponsorContext
  rail: ClaimFpcRailPolicy
  railName: string
  /** The deployment the batch operates on; omitted for the current one. */
  tuple?: Pick<OxideEnvTuple, "l2Token">
  accounts: SponsorAccounts
}

/**
 * The ClaimFPC a registered account's batch rides, with its subscribe leg when it needs one. A
 * subscription the account already holds rides as it is; a portal message mints one, and only on
 * an instance whose rail pays for the batch's calls: the open policy pays for any, and a rail that
 * names its targets pays only for the deployment's token: a subscription note proves the rail
 * admits the account, not that its policy covers the calls. An account the session does not own (a
 * rotated wallet's previous account) cannot mint, so its one answer is a note it holds on an
 * instance the profile publishes, the current one first; a batch pinned to one deployment's
 * instance asks that instance alone. Nothing falls back to an instance this account cannot satisfy,
 * and nothing rides an instance whose rail cannot pay.
 */
export async function registeredRailSponsor(
  deps: RegisteredRailDeps,
  ctx: RegisteredRailContext,
): Promise<ClaimSponsorContext> {
  const token = AztecAddress.fromStringUnsafe(ctx.tuple?.l2Token ?? (await deps.token()))
  const { acting } = ctx.accounts
  // A note already held on the instance the caller asked for rides as it is: the FPC checks the
  // note and the policy, not the registration gate. Minting on any instance needs the key, the
  // identity and a generation.
  if (railCovers(ctx.rail, token)) {
    const holder = await subscribedPayer(deps, ctx.sponsor, ctx.accounts)
    if (holder) return withPayer(ctx.sponsor, holder, acting)
  }
  if (!ctx.tuple && !(await deps.ownsAccount(acting))) {
    const held = await heldOnRetired(deps, ctx, token)
    if (held) return held
  }

  const keys = await deps.keys(acting)
  const identity = await verifiedIdentityFor(deps, acting, keys)
  const pinned = ctx.tuple ? ctx.sponsor.fpcAddress.toString() : undefined
  const targets = registrationTargets(ctx.sponsor, identity).filter(
    (generation) => !pinned || sameFpc(generation.fpcAddress, pinned),
  )
  if (pinned && targets.length === 0) {
    throw new WalletError(
      "invariant",
      `the ClaimFPC at ${pinned} belongs to no generation that holds this account's name, so it ` +
        "cannot sponsor this batch",
    )
  }

  let waiting: RegistrationPending | undefined
  for (const generation of targets) {
    const current = sameFpc(generation.fpcAddress, ctx.sponsor.fpcAddress.toString())
    const sponsor = current
      ? { sponsor: ctx.sponsor, rail: ctx.rail }
      : await sponsorAt(deps, ctx.railName, generation.fpcAddress)
    if (!railCovers(sponsor.rail, token)) continue
    // The payer travels with the instance: another generation's instance has its own.
    const accounts = current ? ctx.accounts : await deps.accounts(sponsor.sponsor)
    const holder = await subscribedPayer(deps, sponsor.sponsor, accounts)
    if (holder) return withPayer(sponsor.sponsor, holder, acting)
    const found = await registrationGateWitness(
      {
        wallet: deps.wallet,
        chain: deps.gateChain(),
        identity,
        generation: { fpcAddress: generation.fpcAddress, namePortal: generation.namePortal },
      },
      keys,
    )
    if ("gate" in found) return { ...sponsor.sponsor, subscribe: { gate: found.gate } }
    waiting ??= found
  }
  throw new RegistrationPendingError(waiting ?? { pending: "message" })
}

/**
 * The first instance the profile has retired on which the batch's payer or acting account holds
 * the rail's note, as the batch rides it; undefined when none does. Its note may sit there because
 * the account subscribed before the profile named the current instance.
 */
async function heldOnRetired(
  deps: RegisteredRailDeps,
  ctx: RegisteredRailContext,
  token: AztecAddress,
): Promise<ClaimSponsorContext | undefined> {
  const record = await deps.contractService.getContractRecord(DEFAULT_CONTRACTS.claimFpc)
  const current = ctx.sponsor.fpcAddress.toString()
  const retired = claimFpcCatalogAddresses(record.address, record.meta).filter(
    (address) => !sameFpc(address, current),
  )
  for (const address of retired) {
    const sponsor = await sponsorAt(deps, ctx.railName, address)
    if (!railCovers(sponsor.rail, token)) continue
    const accounts = await deps.accounts(sponsor.sponsor)
    const holder = await subscribedPayer(deps, sponsor.sponsor, accounts)
    if (holder) return withPayer(sponsor.sponsor, holder, ctx.accounts.acting)
  }
  return undefined
}

/** The rail policy one published instance declares, and that instance registered in this PXE. */
const sponsorAt = (deps: RegisteredRailDeps, railName: string, address: string) =>
  claimSponsorRail(
    deps.wallet,
    deps.contractService,
    railName,
    AztecAddress.fromStringUnsafe(address).toString(),
  )

/**
 * The L1 account this wallet's key owns and the name it holds, across every ClaimFPC generation the
 * deployment still publishes. A factory roll moves the account a key predicts, so the account of an
 * existing user sits under the factory of the generation they registered under. A name this device
 * cannot attribute throws rather than reading as "no account": adopting it and registering over it
 * both lose the account. Read fresh per batch, so a name that lands during the session is seen. A
 * name whose record names another address is this page running an account the wallet has moved
 * past (a backup passkey added elsewhere): the words say so and ask for a reload.
 */
async function verifiedIdentityFor(
  deps: RegisteredRailDeps,
  account: ObsidionAccount,
  keys: RegisteredRailKeys,
): Promise<VerifiedOxideIdentity | undefined> {
  const l2Address = account.getAddress().toString()
  const outcome = await resolveOxideIdentity(
    await deps.generations(),
    deriveBootstrapKey(keys.secretKey).address,
    l2Address,
    deps.addressOn?.(keys, l2Address),
  )
  try {
    return requireVerifiedIdentity(outcome)
  } catch (err) {
    if (err instanceof UnverifiedOxideIdentityError)
      throw new WalletError("account.outdated", err.message, { cause: err })
    throw err
  }
}

const sameFpc = (left: string, right: string) => left.toLowerCase() === right.toLowerCase()

/** Whether this rail pays for calls to `target`: an open rail pays for any, else it names it. */
function railCovers(rail: ClaimFpcRailPolicy, target: AztecAddress): boolean {
  if (claimFpcPolicySponsorsAnyCall(rail.policy)) return true
  return rail.policy.witnesses.some(
    ({ entry }) => entry.kind === KIND_BY_ADDRESS && entry.target.equals(target.toField()),
  )
}

/**
 * The instances this account's registration can ride, the one the profile names current first. A
 * ClaimFPC only accepts the portal message its own Config pins, so an existing user rides the
 * instance of the generation that registered them until oxide re-notifies the current one. Only
 * generations that bind the verified identity are listed: an instance of any other generation
 * cannot gate this account, and a batch that rides it is refused on chain. Several compatible
 * instances are not an ambiguity; the first that answers is taken.
 */
function registrationTargets(
  sponsor: ClaimSponsorContext,
  identity: VerifiedOxideIdentity | undefined,
): IdentityGeneration[] {
  const current = sponsor.fpcAddress.toString()
  const published = identity?.generations ?? []
  return [
    ...published.filter((generation) => sameFpc(generation.fpcAddress, current)),
    ...published.filter((generation) => !sameFpc(generation.fpcAddress, current)),
  ]
}
