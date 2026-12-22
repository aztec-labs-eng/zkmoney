import { WalletError } from "@obsidion/core/errors"
import type { Hex } from "viem"
import {
  requireVerifiedIdentity,
  resolveOxideIdentity,
  type IdentityGeneration,
  type VerifiedOxideIdentity,
} from "../../oxide/oxideIdentityGeneration"
import { createOxideL1Reader, resolveOxideAccountFactory } from "../../oxide/oxideRegistrationDeps"
import { deriveBootstrapKey } from "../../oxide/oxideAccountKeys"
import { requireTupleField, type RegistrationPage } from "../registration/registrationFacts"
import type { NameClaimRecord, NameClaims } from "../account/nameClaims"
import type { OnboardingKeys } from "../registration/onboardingKeys"
import type { Session } from "../session/session"
import type { SponsorAccounts, SponsorSession } from "./sponsorAccounts"
import type { SubscriptionChecks } from "./subscriptionChecks"
import type { Page } from "../page/page"
import {
  type ContractService,
  claimFpcCatalogAddresses,
  claimFpcPolicySponsorsAnyCall,
  hasClaimFpcSubscription,
  KIND_BY_ADDRESS,
  loadClaimFpcPolicy,
  loadClaimFpcPolicyAt,
  registerSponsorFpc,
  type ClaimFpcGateWitness,
  type ClaimFpcRailPolicy,
  type ClaimSponsorContext,
  type ClaimSubscribeContext,
  type FpcRefuelTarget,
  type ObsidionAccount,
  type ObsidionWallet,
} from "@obsidion/sdk"
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import { buildClaimSubscribeWitness } from "../registration/registrationAdapters"
import {
  registrationGateWitness,
  registrationPendingError,
  type RegistrationPending,
} from "./registrationRail"
import { loadOxideGenerations } from "../page/oxideGenerations"
import { generationAddresses } from "../page/generationAddresses"
import { cacheNameClaimFromLog } from "../registration/nameClaimLog"
import { collectOnboardingKeys, sessionOwnsAccount } from "../registration/onboardingKeys"

export interface SponsorParts extends Pick<Session, "nameClaims" | "identity"> {
  auth: SponsorSession
  page: Session["page"] & SponsorPage
  subscriptionChecks: SubscriptionChecks
  oweFpcRefuel: (fpc: FpcRefuelTarget) => void
}

export interface SponsorPage extends RegistrationPage, Pick<Page, "sponsors"> {}

export interface SponsorLegDeps {
  session: ClaimSponsorDeps["session"]
  wallet: ObsidionWallet
  account: ObsidionAccount
  fpcAddress: AztecAddress
  fpcArtifact: ContractArtifact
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

const accountsFor = (deps: ClaimSponsorDeps, sponsor: ClaimSponsorContext) =>
  deps.session.page.sponsors.accounts(
    { ...deps, holdsSubscription: (account) => holdsSubscription(deps, sponsor, account) },
    sponsor,
  )

const sameAccount = (a: ObsidionAccount, b: ObsidionAccount) =>
  a.getAddress().toString() === b.getAddress().toString()

const withPayer = (
  sponsor: ClaimSponsorContext,
  holder: ObsidionAccount,
  acting: ObsidionAccount,
): ClaimSponsorContext =>
  sameAccount(holder, acting) ? sponsor : { ...sponsor, payer: holder.getAddress() }

export interface ClaimSponsorRailOptions {
  tuple?: OxideEnvTuple
}

export async function claimSponsorRail(
  deps: ClaimSponsorRailDeps,
  railName: string,
  opts: ClaimSponsorRailOptions = {},
): Promise<{ sponsor: ClaimSponsorContext; rail: ClaimFpcRailPolicy }> {
  const { rail, fpcAddress } = opts.tuple
    ? await loadClaimFpcPolicyAt(
        deps.contractService,
        railName,
        requireTupleField(opts.tuple, "fpcBeneficiary"),
      )
    : await loadClaimFpcPolicy(deps.contractService, railName)
  return { sponsor: await sponsorFor(deps, rail, fpcAddress!), rail }
}

async function sponsorFor(
  deps: ClaimSponsorRailDeps,
  rail: ClaimFpcRailPolicy,
  address: AztecAddress,
): Promise<ClaimSponsorContext> {
  const artifact = await deps.contractService.getArtifactForContract(
    DEFAULT_CONTRACTS.claimFpc,
    address,
  )
  const fpcArtifact = await registerSponsorFpc(deps.wallet, {
    fpcAddress: address,
    fpcArtifact: artifact,
    railId: rail.railId,
    gate: rail.gate,
    policy: rail.policy,
  })
  return {
    fpcAddress: address,
    fpcArtifact,
    railId: rail.railId,
    gate: rail.gate,
    policy: rail.policy,
  }
}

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
    return registrationSponsor(deps, {
      sponsor,
      rail,
      railName,
      tuple: opts.tuple,
      accounts,
    })
  }
  const leg = legFor(deps, sponsor, rail)
  const holder = await subscribedPayer(leg, accounts)
  if (holder) return withPayer(sponsor, holder, accounts.acting)
  return { ...sponsor, subscribe: await subscribeLeg(leg(accounts.acting)) }
}

const legFor =
  (deps: ClaimSponsorDeps, sponsor: ClaimSponsorContext, rail: ClaimFpcRailPolicy) =>
  (account: ObsidionAccount): SponsorLegDeps => ({
    session: deps.session,
    wallet: deps.wallet,
    account,
    fpcAddress: sponsor.fpcAddress,
    fpcArtifact: sponsor.fpcArtifact,
    rail,
  })

async function subscribedPayer(
  leg: (account: ObsidionAccount) => SponsorLegDeps,
  { payer, acting }: SponsorAccounts,
): Promise<ObsidionAccount | undefined> {
  if (!(await needsSubscription(leg(payer)))) return payer
  if (sameAccount(payer, acting)) return undefined
  return (await needsSubscription(leg(acting))) ? undefined : acting
}

const subscriptionKey = (account: ObsidionAccount, fpcAddress: AztecAddress, railId: number) =>
  `${account.getAddress().toString()}|${fpcAddress.toString()}|${railId}`

type SubscriptionReadDeps = Pick<
  SponsorLegDeps,
  "wallet" | "account" | "fpcAddress" | "fpcArtifact"
> & { rail: Pick<ClaimFpcRailPolicy, "railId">; session: SubscriptionSession }

type SubscriptionSession = Pick<SponsorParts, "subscriptionChecks">

export async function holdsSubscription(
  deps: { session: SubscriptionSession; wallet: ObsidionWallet },
  sponsor: ClaimSponsorContext,
  account: ObsidionAccount,
): Promise<boolean> {
  return !(await needsSubscription({
    session: deps.session,
    wallet: deps.wallet,
    account,
    fpcAddress: sponsor.fpcAddress,
    fpcArtifact: sponsor.fpcArtifact,
    rail: { railId: sponsor.railId },
  }))
}

async function needsSubscription(deps: SubscriptionReadDeps): Promise<boolean> {
  const key = subscriptionKey(deps.account, deps.fpcAddress, deps.rail.railId)
  const check = { toString: () => key, read: () => readSubscription(deps) }
  return !(await deps.session.subscriptionChecks.held(check).read())
}

async function readSubscription(deps: SubscriptionReadDeps): Promise<boolean> {
  try {
    const { value } = await deps.wallet.atAnchor(
      () =>
        hasClaimFpcSubscription(
          deps.wallet,
          deps.fpcAddress,
          deps.fpcArtifact,
          deps.account.getAddress(),
          deps.rail.railId,
        ),
      { fresh: true },
    )
    return value
  } catch (cause) {
    throw new WalletError("sponsorship.unconfirmed", undefined, { cause })
  }
}

export function noteSubscribed(
  deps: { session: SubscriptionSession; account: ObsidionAccount },
  fpcAddress: AztecAddress,
  railId: number,
): void {
  deps.session.subscriptionChecks.landed(subscriptionKey(deps.account, fpcAddress, railId))
}

async function recoverNameClaim(
  nameClaims: Pick<NameClaims, "put">,
  secretKey: Parameters<typeof deriveBootstrapKey>[0],
  { address, tag }: { address: string; tag: string },
  { chain }: Pick<RegistrationPage, "chain">,
): Promise<NameClaimRecord | null> {
  const tuple = await chain.oxideTuple.read()
  const accountFactory = resolveOxideAccountFactory({ tuple })
  const registry = requireTupleField(tuple, "registry") as Hex
  const publicClient = chain.l1Client()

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

async function subscribeLeg(deps: SponsorLegDeps): Promise<ClaimSubscribeContext | undefined> {
  const keys = await collectOnboardingKeys(deps.session, deps.account)
  const gate = await gateWitness(deps, keys)
  if (!gate) return undefined
  return { gate }
}

export const savedNameClaim = (session: Pick<Session, "nameClaims">, account: ObsidionAccount) =>
  session.nameClaims.get(account.getAddress().toString())

async function gateWitness(
  deps: SponsorLegDeps,
  keys: OnboardingKeys,
): Promise<ClaimFpcGateWitness | undefined> {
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

async function verifiedIdentityFor(
  deps: ClaimSponsorDeps,
  keys: OnboardingKeys,
): Promise<VerifiedOxideIdentity | undefined> {
  const l2Address = deps.account.getAddress().toString()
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

const sameFpc = (left: string, right: string) => left.toLowerCase() === right.toLowerCase()

function railCovers(rail: ClaimFpcRailPolicy, target: AztecAddress): boolean {
  if (claimFpcPolicySponsorsAnyCall(rail.policy)) return true
  return rail.policy.witnesses.some(
    ({ entry }) => entry.kind === KIND_BY_ADDRESS && entry.target.equals(target.toField()),
  )
}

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

interface RegistrationSponsorContext {
  sponsor: ClaimSponsorContext
  rail: ClaimFpcRailPolicy
  railName: string
  tuple?: OxideEnvTuple
  accounts: SponsorAccounts
}

async function registrationSponsor(
  deps: ClaimSponsorDeps,
  ctx: RegistrationSponsorContext,
): Promise<ClaimSponsorContext> {
  const token = AztecAddress.fromStringUnsafe(
    ctx.tuple?.l2Token ?? (await deps.session.page.chain.oxideTuple.read()).l2Token,
  )
  const { acting } = ctx.accounts
  if (railCovers(ctx.rail, token)) {
    const holder = await subscribedPayer(legFor(deps, ctx.sponsor, ctx.rail), ctx.accounts)
    if (holder) return withPayer(ctx.sponsor, holder, acting)
  }
  if (!ctx.tuple && !(await sessionOwnsAccount(deps.session, acting))) {
    const held = await heldOnRetired(deps, ctx, token)
    if (held) return held
  }

  const keys = await collectOnboardingKeys(deps.session, acting)
  const identity = await verifiedIdentityFor(deps, keys)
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
    const address = AztecAddress.fromStringUnsafe(generation.fpcAddress)
    const current = sameFpc(generation.fpcAddress, ctx.sponsor.fpcAddress.toString())
    const sponsor = current
      ? { sponsor: ctx.sponsor, rail: ctx.rail }
      : await sponsorAt(deps, ctx.railName, address)
    if (!railCovers(sponsor.rail, token)) continue
    const accounts = current ? ctx.accounts : await accountsFor(deps, sponsor.sponsor)
    const holder = await subscribedPayer(legFor(deps, sponsor.sponsor, sponsor.rail), accounts)
    if (holder) return withPayer(sponsor.sponsor, holder, acting)
    const found = await registrationGateWitness(
      {
        wallet: deps.wallet,
        page: deps.session.page,
        identity,
        generation: { fpcAddress: generation.fpcAddress, namePortal: generation.namePortal },
      },
      keys,
    )
    if ("gate" in found) return { ...sponsor.sponsor, subscribe: { gate: found.gate } }
    waiting ??= found
  }
  throw registrationPendingError(waiting ?? { pending: "message" })
}

async function heldOnRetired(
  deps: ClaimSponsorDeps,
  ctx: RegistrationSponsorContext,
  token: AztecAddress,
): Promise<ClaimSponsorContext | undefined> {
  const record = await deps.contractService.getContractRecord(DEFAULT_CONTRACTS.claimFpc)
  const current = ctx.sponsor.fpcAddress.toString()
  const retired = claimFpcCatalogAddresses(record.address, record.meta).filter(
    (address) => !sameFpc(address, current),
  )
  for (const address of retired) {
    const sponsor = await sponsorAt(deps, ctx.railName, AztecAddress.fromStringUnsafe(address))
    if (!railCovers(sponsor.rail, token)) continue
    const accounts = await accountsFor(deps, sponsor.sponsor)
    const holder = await subscribedPayer(legFor(deps, sponsor.sponsor, sponsor.rail), accounts)
    if (holder) return withPayer(sponsor.sponsor, holder, ctx.accounts.acting)
  }
  return undefined
}

async function sponsorAt(
  deps: ClaimSponsorDeps,
  railName: string,
  address: AztecAddress,
): Promise<{ sponsor: ClaimSponsorContext; rail: ClaimFpcRailPolicy }> {
  const { rail } = await loadClaimFpcPolicyAt(deps.contractService, railName, address.toString())
  return { sponsor: await sponsorFor(deps, rail, address), rail }
}
