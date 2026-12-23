/**
 * Manual sweep for a funded registration deposit: the user submits the relayer's own
 * register-deploy-and-sweep for a SIPA no relayer picked up. It registers the name, pays the
 * on-chain registration fee out of the deposit (a broadcast-time waiver is honored), and bridges
 * the remainder — manual only skips the relayer, never the fee.
 *
 * Only the submitted transaction is persisted for this path: one passkey assertion recovers the
 * master secret, the derivation is recomputed and checked against the record's address before
 * anything is signed (fail closed), and the NameClaim comes from the device cache or a claim-server
 * re-request (see `requireNameClaim`). The submission rides the same injected-wallet /
 * desktop-bridge channel as the plain deposit's self-sweep.
 */

import { createPublicClient, type Address, type Hex, type PublicClient } from "viem"
import { registrationFloor } from "@obsidion/core/constants"
import { EMPTY_SIGNED_TERMS, type SignedTermsArg } from "@obsidion/sdk"
import {
  accountServiceFor,
  buildRegistrationR1Install,
  buildRegistrationSelfSweepCall,
  createOxideL1Reader,
  createRegistrationSipaDeriver,
  deriveRecordedRegistrationSipa,
  deriveBootstrapKey,
  registrationConsent,
  createResolverSharedSecretSealer,
  type ResolverSharedSecretSealer,
  readSipaFunding,
  settledBalance,
  submissionGone,
  type AddressScreener,
  type OxideL1Reader,
  type OxideRegistrationEnv,
  type PendingRegistrationRecord,
  type RegistrationSipaDeriver,
  type RegistrationStore,
  type SipaDeposits,
  type SipaFundingToken,
  type SipaProcessingState,
  type SipaSweepSubject,
  type SubmittedTx,
  type DepositTokenFacts,
  type Page,
  type Session,
  type SignupStash,
  readRegistrationSchedule,
  seededRegistrationSalt,
  type L1ExitChannel,
  type L1Exits,
  type L1ExitStage,
  l1Transport,
  oxideAccountPasskey,
  requireTupleField,
  sipaFundingTokens,
  type OnboardingKeys,
  assertSweepCapacity,
  readSipaDeployed,
  revertedSweepError,
  submitSweep,
} from "@obsidion/front-core/headless"
import type { OxideEnvTuple, RegistrationSchedule } from "@obsidion/core/types"
import { WalletError, bestEffort } from "@obsidion/core/errors"
import { fmt } from "../../fmt"
import type { AskRules } from "../../registration/registrationAsk"
import copy from "../../registration/registrationSweep.copy"
import { requireNameClaim } from "./nameClaim"

/** A blocked verdict throws Predicate's own reason, stopping the sweep before signing. */
export async function assertScreened(
  screen: AddressScreener["screen"] | undefined,
  address: Address,
): Promise<void> {
  if (!screen) return
  const verdict = await screen(address)
  if (verdict.compliant) return
  const reason = verdict.reason?.message
  throw reason
    ? new WalletError("sweep.addressRefused", reason, { data: { reason } })
    : new WalletError("sweep.addressBlocked")
}

export interface ManualRegistrationSweepOptions {
  /** This build's registration asks, which a re-issued claim's ticket is read against. */
  rules: AskRules
  /** Recovered account keys — the caller runs the passkey assertion so the prompt has UI context. */
  keys: Pick<OnboardingKeys, "secretKey" | "account">
  /** Bridge mode: the address the deposit fee is paid to. */
  destination?: Address
  /** Injected-wallet mode: pins the submitting account. */
  from?: Hex
  /** Screens the paid address once the channel resolves it; a blocked verdict stops the sweep before signing. */
  screen?: AddressScreener["screen"]
  onHelperOpened?: (submitUrl: string) => void
  onStage?: (stage: L1ExitStage) => void
  /** Progress the sweep makes before it reaches a channel stage, such as waiting out a name-claim refusal. */
  onNotice?: (message: string) => void
}

type OwnedArgs<F> = F extends (own: never, ...rest: infer A) => unknown ? A : never

/** What a sweep reads and writes beside the record and the keys. */
export interface RegistrationSweepDeps {
  env: OxideRegistrationEnv
  tuple: OxideEnvTuple
  client: PublicClient
  reader: OxideL1Reader
  derive: RegistrationSipaDeriver
  /** Seals the account's resolver shared secret for the record the consent covers. */
  seal: ResolverSharedSecretSealer
  claim(...args: OwnedArgs<typeof requireNameClaim>): ReturnType<typeof requireNameClaim>
  /** The controller's own schedule. */
  schedule(): Promise<RegistrationSchedule>
  /** The fee token portal's per-transaction cap. */
  cap(): Promise<bigint>
  /** Every token the address accepts, the registration token first. */
  tokens(): Promise<[SipaFundingToken, ...SipaFundingToken[]]>
  /** Why the address's sweep would wait, read now. */
  capacity(live: Omit<SipaSweepSubject, "sipaAddress">): Promise<SipaProcessingState | undefined>
  channel(): Promise<L1ExitChannel>
  registrations: Pick<RegistrationStore, "apply">
  sipaDeposits: Pick<SipaDeposits, "get" | "apply">
  /** Wall time, ms epoch. */
  now(): number
}

/** What a manual sweep reads and writes of the session and of the page it runs on. */
export type RegistrationSweepSession = Pick<
  Session,
  "registrations" | "sipaDeposits" | "nameClaims" | "sipaProcessingObserver"
> & {
  signup?: Pick<SignupStash, "grantToken">
  page: Page & DepositTokenFacts
}

/** `runRegistrationSweep` over the page's deployment, L1 reads and exit channel. */
export async function manualRegistrationSweep(
  session: RegistrationSweepSession,
  record: PendingRegistrationRecord,
  opts: ManualRegistrationSweepOptions,
): Promise<Hex> {
  const { config, chain } = session.page
  const { tuple, env, publicClient } = await chain.oxideEnv.read()
  return runRegistrationSweep(
    {
      env,
      tuple,
      client: publicClient,
      reader: createOxideL1Reader(publicClient),
      derive: createRegistrationSipaDeriver({ publicClient, env, tuple }),
      seal: createResolverSharedSecretSealer({
        publicClient,
        operatorRecords: (registry) => chain.scans.operatorRecords(registry, tuple).read(),
      }),
      claim: (...args) =>
        requireNameClaim(
          {
            nameClaims: session.nameClaims,
            registrations: session.registrations,
            signup: session.signup,
            page: session.page,
            rules: opts.rules,
            accountService: (keys, grantToken) =>
              accountServiceFor(config, keys, session.page.now, grantToken),
          },
          ...args,
        ),
      schedule: () => readRegistrationSchedule(session.page),
      cap: () =>
        chain.feeTokenBridgeTuple
          .read()
          .then((fee) => chain.txAmountCap(requireTupleField(fee, "portal") as Address).read()),
      tokens: () => sipaFundingTokens(session.page, record.depositToken as Address, "registration"),
      capacity: (live) =>
        session.sipaProcessingObserver?.refreshForSweep(record.sipaAddress, live) ??
        Promise.resolve(undefined),
      channel: () =>
        registrationSweepChannel(
          session.page.platform.l1,
          config.l1ChainId,
          record,
          createPublicClient({ transport: l1Transport(config) }),
          opts,
        ),
      registrations: session.registrations,
      sipaDeposits: session.sipaDeposits,
      now: session.page.now,
    },
    record,
    opts,
  )
}

/**
 * Re-derive, guard, and submit the registration sweep for `record`. Resolves to the L1 tx hash. A
 * sweep already submitted settles before another is signed.
 */
export async function runRegistrationSweep(
  deps: RegistrationSweepDeps,
  record: PendingRegistrationRecord,
  opts: Pick<ManualRegistrationSweepOptions, "keys" | "screen" | "onNotice">,
): Promise<Hex> {
  const { env, client: publicClient } = deps
  const submitted = record.submittedSweep
  const learned = (tx: SubmittedTx) =>
    bestEffort(
      "unknown",
      deps.registrations.apply(record.sipaAddress, { type: "sweepSubmitted", tx }),
    )
  if (submitted && !(await submissionGone(publicClient, submitted, learned, deps.now())))
    return settleSweep(deps, record, await deps.channel(), submitted.txHash)
  // A replaced or dropped sweep is cleared; the balance read below refuses a swept address.
  if (submitted)
    await deps.registrations.apply(record.sipaAddress, {
      type: "submissionFailed",
      txHash: submitted.txHash,
    })
  const derivation = await deriveRecordedRegistrationSipa(
    deps.derive,
    {
      owner: record.account as Address,
      nameHash: record.nameHash as Hex,
      l2Address: record.l2Address as Hex,
      fee: BigInt(record.fee),
      masterSecret: opts.keys.secretKey,
    },
    record.sipaAddress as Address,
    seededRegistrationSalt(deps.sipaDeposits),
  )
  const lands = derivation.sipaAddress.toLowerCase() === record.sipaAddress.toLowerCase()
  // The address is the intent's under the deployment that minted it; one that re-derives elsewhere
  // belongs to a replaced deployment, whose controller refuses its sweep. Recovery frees it.
  await deps.registrations.apply(record.sipaAddress, { type: "derived", lands })
  if (!lands) throw new WalletError("registration.addressRetired")

  // Read before the claim: the controller's own fee is what tells a terms-less cached claim apart
  // from one that cannot price this address, so it decides whether the service is asked at all.
  const controllerSchedule = await bestEffort("unknown", deps.schedule())
  const claim = await deps.claim(record, opts.keys, {
    onNotice: opts.onNotice,
    controllerFee: controllerSchedule?.fee,
  })

  const schedule = claim.terms
    ? { fee: BigInt(claim.terms.fee), min: BigInt(claim.terms.minDeposit) }
    : controllerSchedule
  const priced = schedule !== undefined && schedule.fee === BigInt(record.fee)
  const floor = priced ? registrationFloor(schedule) : undefined
  // The pre-flight checks the same cap the sweep enforces, the fee token row's, so an unread cap signs nothing.
  const cap = await bestEffort("registration.capUnread", deps.cap())
  // The SIPA swaps whichever accepted token it holds into the fee token at sweep time, and the
  // controller floors what lands, so a swapped deposit is judged on the least the swap may settle.
  const tokens = await deps.tokens()
  const covers = (balance: bigint, sent: SipaFundingToken) =>
    floor !== undefined && settledBalance(tokens[0], sent, balance) >= floor
  const fee = BigInt(record.fee)
  const { token, status } = await readSipaFunding(publicClient, {
    sipa: record.sipaAddress as Address,
    routes: tokens.map((sent) => ({
      token: sent,
      settlesIn: tokens[0],
      fee,
      txAmountCap: cap ?? 0n,
    })),
    accepted: floor === undefined ? undefined : covers,
    decided: floor !== undefined && cap !== undefined,
  })
  if (status.balance === 0n) throw new WalletError("deposit.alreadySwept")
  if (!priced) {
    // A signed schedule naming another fee is the price this address is shut out of for good: only
    // a recovery frees the funds. A claim that carried none fell back to the deployment's own
    // figures, and a re-signed one may yet price it.
    throw new WalletError(
      claim.terms ? "registration.priceCommitted" : "registration.quoteUnusable",
    )
  }
  if (cap === undefined) {
    throw new WalletError("registration.capUnread")
  }
  if (!covers(status.scaledBalance, token)) {
    throw new WalletError("registration.depositShort")
  }
  // The rail can lag this balance or lack the record; the re-derived address pins its origin. The
  // amount is in the token the SIPA holds, which may not be the fee token.
  const live: Omit<SipaSweepSubject, "sipaAddress"> = {
    l1ChainId: record.l1ChainId,
    origin: derivation.origin,
    phase: "funded",
    amountAtomic: status.balance.toString(),
    tokenAddress: token.address,
    tokenDecimals: token.decimals,
    intent: "registration",
    registrationFee: record.fee,
  }
  const checkCapacity = () => deps.capacity(live)
  await assertSweepCapacity(checkCapacity)

  // The SIPA resolves the metadata registry off the NameRegistry at sweep time, and signs the
  // consent over its own address, so both are read the same way the sweep will. The shared secret is sealed
  // here, and the consent covers the handover the sweep posts.
  const { reader } = deps
  const bootstrap = deriveBootstrapKey(opts.keys.secretKey)
  const { consentSig, handover } = await registrationConsent(
    opts.keys.secretKey,
    record.account as Address,
    { recordData: derivation.recordData, sipaAddress: record.sipaAddress as Address },
    env,
    reader,
    deps.seal,
    await oxideAccountPasskey(opts.keys.account.getAuthProvider()),
  )
  const signedTerms: SignedTermsArg = claim.terms
    ? {
        fee: BigInt(claim.terms.fee),
        minDeposit: BigInt(claim.terms.minDeposit),
        nonce: BigInt(claim.terms.nonce),
        deadline: BigInt(claim.terms.deadline),
        signature: claim.terms.signature as Hex,
      }
    : EMPTY_SIGNED_TERMS

  if (!record.r1Key || !record.credentialId) {
    throw new WalletError(
      "invariant",
      "pending registration record lacks the passkey to install — cannot sweep",
    )
  }
  const r1Install = await buildRegistrationR1Install(
    opts.keys.secretKey,
    record.account as Address,
    env,
    reader,
    record.r1Key,
    record.credentialId,
    derivation.origin.implementation,
    record.backup,
  )

  const channel = await deps.channel()
  await assertScreened(opts.screen, channel.target)
  const deployed = await readSipaDeployed(publicClient, record.sipaAddress as Address)
  const call = buildRegistrationSelfSweepCall(
    {
      sipaAddress: record.sipaAddress as Address,
      sipaArgs: derivation.sipaArgs,
      registrationData: derivation.registrationData,
      consentSig,
      bootstrap: bootstrap.address,
      domainAuth: {
        nonce: BigInt(claim.nonce),
        deadline: BigInt(claim.deadline),
        signature: claim.signature as Hex,
      },
      signedTerms,
      r1Install,
      handover,
    },
    {
      deployed,
      relayer: channel.target,
      manifest: {
        sipaFactory: derivation.origin.sipaFactory,
        token: token.address,
      },
    },
  )

  const hash = await submitSweep(channel, call.to, call.data)
  const at = deps.now()
  const sent = await bestEffort("unknown", publicClient.getTransaction({ hash }))
  const saved = {
    type: "sweepSubmitted",
    tx: { txHash: hash, at, from: sent?.from, nonce: sent?.nonce },
  } as const
  await bestEffort("unknown", deps.registrations.apply(record.sipaAddress, saved))
  return settleSweep(deps, record, channel, hash, checkCapacity)
}

/** Waits out a submitted sweep's receipt: a landed one is stamped, a failed one cleared. */
async function settleSweep(
  deps: RegistrationSweepDeps,
  record: PendingRegistrationRecord,
  channel: L1ExitChannel,
  hash: Hex,
  checkCapacity?: () => Promise<SipaProcessingState | undefined>,
): Promise<Hex> {
  if (!(await channel.waitForReceipt(hash))) {
    await deps.registrations.apply(record.sipaAddress, { type: "submissionFailed", txHash: hash })
    const state = checkCapacity && (await bestEffort("unknown", checkCapacity()))
    throw revertedSweepError(hash, state, [
      "registration.sweepReverted",
      "registration.sweepRevertedCapacity",
    ])
  }
  // The receipt is authoritative: the detection tick and the rail's sync loop reconcile from the
  // Sweep event, so a failed local stamp must not report a landed sweep as failed. The rail stamp
  // clears the stuck-sweep affordance on the deposit surface too.
  await bestEffort(
    "storage.unavailable",
    deps.registrations
      .apply(record.sipaAddress, { type: "swept", txHash: hash })
      .then(() => deps.sipaDeposits.apply(record.sipaAddress, { type: "sweepSent", txHash: hash })),
  )
  return hash
}

/** Same channel split as the plain self-sweep: the connected wallet, or the helper page. */
async function registrationSweepChannel(
  l1: L1Exits,
  chainId: number,
  record: PendingRegistrationRecord,
  publicClient: PublicClient,
  opts: ManualRegistrationSweepOptions,
): Promise<L1ExitChannel> {
  if (!l1.viaHelperPage()) {
    return await l1.walletChannel({ from: opts.from, onStage: opts.onStage })
  }
  if (!opts.destination) {
    throw new WalletError("sweep.tipDestinationMissing")
  }
  return l1.helperPageChannel({
    destination: opts.destination,
    chainId,
    publicClient,
    display: {
      title: copy.helperPage.title,
      lines: [
        [copy.helperPage.name, fmt(copy.helperPage.nameValue, { tag: record.tag })],
        [copy.helperPage.depositAddress, record.sipaAddress],
        [copy.helperPage.tipTo, opts.destination],
      ],
    },
    onHelperOpened: opts.onHelperOpened,
    onStage: opts.onStage,
  })
}
