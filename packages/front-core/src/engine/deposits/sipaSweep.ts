/**
 * The self-sweep exit's parts: the user submits the relayer's own deploy-and-sweep transaction for
 * a deposit no relayer picked up, pushing the funds FORWARD into the portal and on into their
 * private balance. Any EOA may submit it; the deposit fee returns to whoever is named as
 * `relayer`, which here is the user's own L1 address.
 *
 * A received deposit is the deposit intent: the deploy-and-sweep binds the SIPA clone to
 * `(depositImplementation, intentHash = keccak256(abi.encode(recipientCommitment)))` and reveals
 * `abi.encode(recipientCommitment)` at sweep with no proofs. The intent builders + calldata come
 * from the SIPA-intents lib (via the local mirror until it vendors); this file supplies the manifest
 * addresses the create2 derivation binds to, the pre-submit funding guard and the sweep's errors.
 * The flow that picks the channel and reads the chain is wallet-features' `selfSweep`.
 *
 * Nothing is settled here. A confirmed sweep only moves the funds into the portal; the L2 claim is
 * the sync loop's job on its next pass, which reads the very `Sweep` event this transaction emits.
 */
import type { Address, Hex, PublicClient } from "viem"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { depositPayoutTokenFor } from "@obsidion/l1-contracts/deposit_tokens.js"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import {
  buildDepositIntent,
  buildSipaSweepCall,
  classifyPortalCapError,
  OxideSipaIntent,
  SELF_BROADCAST_RESWEEPABLE,
  isIntentDeployArgs,
  sipaFactoryOf,
  type PortalCapErrorKind,
  type SipaSweepDeployArgs,
  type SipaFundingStatus,
} from "@obsidion/sdk"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { WalletError, bestEffort, type ErrorCode } from "@obsidion/core/errors"
import { computeLegacySIPAAddress } from "@obsidion/l1-contracts/legacy_sipa_address.js"
import { computeSIPAAddress } from "@obsidion/l1-contracts/sipa_address.js"
import { computeIntentSIPAAddress } from "@obsidion/l1-contracts/intent_sipa_address.js"
import {
  sipaSweepAllowed,
  type SipaProcessingState,
  type SipaSweepBlocker,
} from "../../core/services/deposits/sipaProcessing"
import type { SipaSweepSubject } from "../../oxide/sipaProcessingObserver"
import { isNativeEth, NATIVE_ETH, sweepTokenOf } from "../../oxide/sipaFunding"
import type { L1ExitChannel } from "../page/page"
import { requireTupleField } from "../registration/registrationFacts"
import { settlementOf, type DepositTokens } from "./depositTokens"
import { originDeployArgs, type SipaDeposit, type SipaDeposits } from "./sipaDeposits"

/**
 * The address is already empty: the relayer won the race and the funds are on their way. Not a
 * fault. A zero read on a record without its own token was against the current deployment's token,
 * so it proves nothing.
 */
export const emptiedError = (tracked: boolean) =>
  new WalletError(tracked ? "deposit.alreadySwept" : "deposit.untrackedEmpty")

const BLOCKED: Record<SipaSweepBlocker["kind"], ErrorCode> = {
  "capacity": "sweep.capacity",
  "ceiling": "sweep.ceiling",
  "operation-cap": "sweep.operationCap",
}

const REFUSED: Record<PortalCapErrorKind, ErrorCode> = {
  "global-limit": "sweep.globalLimit",
  "tx-limit": "sweep.operationCap",
  "frozen": "sweep.frozen",
}

const REFUSALS: ReadonlySet<ErrorCode> = new Set([
  ...Object.values(BLOCKED),
  ...Object.values(REFUSED),
  "sweep.belowFee",
  "sweep.noRoute",
  "sweep.noRouteUnnamed",
])

/**
 * A sweep stopped for a reason the user can act on: capacity, the per-deposit ceiling, a frozen portal, a balance
 * under the fee or a token with no sweep route. The sheet shows it beside the action instead of reporting it as a
 * fault.
 */
export const isSweepRefusal = (e: unknown): e is WalletError =>
  e instanceof WalletError && REFUSALS.has(e.code)

/** Re-reads the deposit's portal before a manual sweep and stops it while a blocker is confirmed. */
export async function assertSweepCapacity(
  check: (() => Promise<SipaProcessingState | undefined>) | undefined,
): Promise<void> {
  const state = await check?.()
  if (!sipaSweepAllowed(state)) throw new WalletError(BLOCKED[state!.blocker!.kind])
}

/**
 * Submit a sweep, turning a portal refusal decoded from the estimate into its own copy. A deploy-and-sweep batch
 * hides the portal's revert, and so does the desktop helper page; those failures pass through unchanged.
 */
export async function submitSweep(channel: L1ExitChannel, to: Address, data: Hex): Promise<Hex> {
  try {
    return await channel.sendTransaction(to, data)
  } catch (err) {
    const kind = classifyPortalCapError(err)
    throw kind ? new WalletError(REFUSED[kind]) : err
  }
}

/**
 * A reverted receipt carries no reason. A capacity read taken now can show a current blocker, but not that it caused
 * this failure, so the copy says both.
 */
export function revertedSweepError(
  hash: Hex,
  state: SipaProcessingState | undefined,
  [plain, capacity]: [ErrorCode, ErrorCode],
): WalletError {
  return new WalletError(state?.blocker?.kind === "capacity" ? capacity : plain, undefined, {
    data: { hash },
  })
}

/** The manifest surface the derivation and the sweep bind to. */
export interface SweepManifest {
  /** The deposit factory. */
  sipaFactory: Address
  /** The deployment's ForwardingTable: its rows route the sweep. */
  forwardingTable: Address
  portal: Address
  /** Part of an intent-factory or legacy SIPA's CREATE2 preimage. */
  rollupVersion: bigint
  token: Address
}

export interface SweepDeps {
  channel: L1ExitChannel
  manifest: SweepManifest
  /** The implementation the deposit factory clones for new SIPAs. */
  implementation: Address
  /** The row portal's `TX_AMOUNT_CAP()`. */
  txAmountCap: bigint
  /** Non-empty `getCode` — a deployed SIPA is swept directly, an undeployed one deploy-and-swept. */
  readDeployed: (sipa: Address) => Promise<boolean>
  readFunding: (sipa: Address, token: Address) => Promise<SipaFundingStatus>
  /** Offline create2 prediction (`computeLegacySIPAAddress`), checked before any deploy. */
  predict: (args: SipaSweepDeployArgs) => Promise<Address>
  store: Pick<SipaDeposits, "apply">
  /**
   * A new capacity read of the deposit's own portal, given the funding just read; undefined where
   * no observer runs.
   */
  checkCapacity?: (
    live: Omit<SipaSweepSubject, "sipaAddress">,
  ) => Promise<SipaProcessingState | undefined>
  /** Injectable for tests. */
  build?: typeof buildSipaSweepCall
}

/**
 * The deploy args for `record` as the deposit intent. The recipient's stealth `recipientHash` is
 * the intent's `recipientCommitment`; the clone commits to `(implementation, intentHash)` where
 * `intentHash = keccak256(abi.encode(recipientCommitment))` and `implementation` is the deposit
 * intent type. `resweepable` is the web wallet's own broadcast flag — every address this wallet
 * hands out is derived under it — and the args are checked against `computeLegacySIPAAddress` before they
 * are used, so a record derived under anything else fails closed rather than deploying to a
 * stranger's address.
 */
export function sweepDeployArgs(
  record: Pick<SipaDeposit, "recipientHash" | "recoveryAddress" | "origin">,
  manifest: SweepManifest,
  implementation: Address,
): SipaSweepDeployArgs {
  if (record.origin) return originDeployArgs(record.origin)
  const { intentHash } = buildDepositIntent({
    implementation,
    recipientCommitment: record.recipientHash as Hex,
  })
  return {
    implementation,
    intentHash,
    recoveryAddress: record.recoveryAddress as Address,
    rollupVersion: manifest.rollupVersion,
    resweepable: SELF_BROADCAST_RESWEEPABLE,
  }
}

/**
 * Guard the sweep, then submit it. The funding read is the honest failure: a relayer that won the
 * race leaves nothing to sweep and the transaction would revert in the user's wallet, and a balance
 * that fell to the fee floor or was topped up past the per-operation ceiling can never be swept at all.
 */
export async function selfSweepDeposit(record: SipaDeposit, deps: SweepDeps): Promise<Hex> {
  const { manifest } = deps
  if (!record.recipientHash || (!record.recoveryAddress && !record.origin)) {
    throw new WalletError("sweep.detailsPending")
  }
  // A record may name ETH by the zero address; the sweep names it by the route's marker.
  const token = sweepTokenOf((record.tokenAddress as Address | undefined) ?? manifest.token)
  const funding = await deps.readFunding(record.sipaAddress, token)
  if (funding.balance === 0n) throw emptiedError(!!record.tokenAddress)
  if (!funding.sweepable) {
    // The fee comes off first, and the ceiling measures what is forwarded after it. `scaledBalance`
    // is the balance in the fee's denomination.
    throw new WalletError(
      funding.scaledBalance - funding.fee > deps.txAmountCap
        ? BLOCKED["operation-cap"]
        : "sweep.belowFee",
    )
  }
  // The rail may not have seen this funding yet.
  const decimals = record.tokenDecimals ?? DEFAULT_DECIMALS
  const live = {
    l1ChainId: record.l1ChainId,
    origin: record.origin,
    phase: record.phase,
    amountAtomic: funding.balance.toString(),
    tokenAddress: token,
    tokenDecimals: decimals,
  }
  await assertSweepCapacity(deps.checkCapacity && (() => deps.checkCapacity!(live)))

  // The deposit intent: forward the whole balance to the recipient, no fee, no proofs. The record
  // revealed at sweep is `abi.encode(recipientCommitment)`; the clone delegates to the deposit impl.
  const intent = buildDepositIntent({
    implementation: deps.implementation,
    recipientCommitment: record.recipientHash as Hex,
  })
  const deployed = await deps.readDeployed(record.sipaAddress)
  const deployArgs = sweepDeployArgs(record, manifest, deps.implementation)
  if (!deployed) {
    const predicted = await deps.predict(deployArgs)
    if (predicted.toLowerCase() !== record.sipaAddress.toLowerCase()) {
      throw new WalletError("sweep.addressMismatch")
    }
  }

  const call = (deps.build ?? buildSipaSweepCall)({
    deployed,
    sipaFactory: record.origin?.sipaFactory ?? manifest.sipaFactory,
    sipa: record.sipaAddress,
    deployArgs,
    sweepArgs: {
      token,
      relayer: deps.channel.target,
      intentData: intent.intentData,
      proofs: intent.proofs,
    },
  })

  const hash = await submitSweep(deps.channel, call.to, call.data)
  if (!(await deps.channel.waitForReceipt(hash))) {
    const state = deps.checkCapacity && (await bestEffort("unknown", deps.checkCapacity(live)))
    throw revertedSweepError(hash, state, ["sweep.reverted", "sweep.revertedCapacity"])
  }
  // Deliberately not terminal: the funds are in the portal, not the balance. The record stays on
  // the fast scan lane, and the next sync reads this very transaction's `Sweep` event and drives
  // the claim. `sweepTxHash` on a `sweeping` record is the "submitted" marker both exits check.
  await deps.store.apply(record.sipaAddress, { type: "sweepSent", txHash: hash })
  return hash
}

/** The manifest fields a sweep cannot be built without. */
export function sweepManifestFrom(tuple: OxideEnvTuple): SweepManifest {
  const rollupVersion = requireTupleField(tuple, "rollupVersion")
  if (!/^\d+$/.test(rollupVersion)) {
    throw new WalletError(
      "invariant",
      `oxide manifest has a non-numeric rollupVersion ("${rollupVersion}")`,
    )
  }
  return {
    sipaFactory: sipaFactoryOf(tuple, OxideSipaIntent.Deposit),
    forwardingTable: requireTupleField(tuple, "forwardingTable") as Address,
    portal: requireTupleField(tuple, "portal") as Address,
    rollupVersion: BigInt(rollupVersion),
    token: requireTupleField(tuple, "token") as Address,
  }
}

/** The row a sweep of one token reads, and the factor that scales its balance into the row token's units. */
export interface SweepRow {
  rowToken: Address
  /** The swept token's decimals. */
  decimals: number
  balanceScale: bigint
}

/** The row a sweep of `token` settles on; undefined for a token the table routes no sweep of for this intent. */
export function sweepRowOf(tokens: DepositTokens, token: Address): SweepRow | undefined {
  const swept = sweepTokenOf(token).toLowerCase()
  const sent = tokens.options.find((t) => t.address.toLowerCase() === swept)
  if (!sent) return undefined
  const row = settlementOf(tokens, sent)
  return {
    rowToken: sent.settlesIn,
    decimals: sent.decimals,
    balanceScale: 10n ** BigInt(Math.max(row.decimals - sent.decimals, 0)),
  }
}

/**
 * The row a sweep of `token` settles on in a recorded table, which the current one may no longer list: the token's
 * own, or the row token Oxide's SIPA swaps it into on `chainId`. ETH, by either of its names, is the route's marker,
 * which a mainnet SIPA wraps into WETH, and has 18 decimals without a read.
 */
export async function recordedSweepRow(
  chainId: number | bigint,
  token: Address,
  decimalsOf: (token: Address) => Promise<number>,
): Promise<SweepRow> {
  const swept = sweepTokenOf(token)
  const sent = EthAddress.fromString(swept)
  const payout = depositPayoutTokenFor(BigInt(chainId), sent)
  const rowToken = payout.equals(sent) ? swept : (payout.toString() as Address)
  const read = (t: Address) =>
    isNativeEth(t) ? Promise.resolve(NATIVE_ETH.decimals) : decimalsOf(t)
  const [decimals, rowDecimals] = await Promise.all([read(swept), read(rowToken)])
  return { rowToken, decimals, balanceScale: 10n ** BigInt(Math.max(rowDecimals - decimals, 0)) }
}

/**
 * Offline create2 prediction from the viem-shaped deploy args — the deposit intent's SIPA address.
 * Mirrors `SIPAFactory.predictSIPA`, which stays the source of truth; this is the pre-deploy
 * parity check.
 */
export function sipaAddressFromArgs(sipaFactory: Address, args: SipaSweepDeployArgs): Address {
  const common = {
    sipaFactory: EthAddress.fromString(sipaFactory),
    implementation: EthAddress.fromString(args.implementation),
    intentHash: Buffer.from(args.intentHash.slice(2), "hex"),
    resweepable: args.resweepable,
  }
  if ("recoveryAddress" in args) {
    return computeLegacySIPAAddress({
      ...common,
      rollupVersion: args.rollupVersion,
      recoveryAddress: EthAddress.fromString(args.recoveryAddress),
    }).toString() as Address
  }
  const recoveryCommitment = Fr.fromString(args.recoveryCommitment)
  return (
    isIntentDeployArgs(args)
      ? computeIntentSIPAAddress({
          ...common,
          recoveryCommitment,
          rollupVersion: args.rollupVersion,
          forwardingTable: EthAddress.fromString(args.forwardingTable),
        })
      : computeSIPAAddress({ ...common, recoveryCommitment })
  ).toString() as Address
}

/** Whether the SIPA clone already exists on L1. */
export async function readSipaDeployed(
  publicClient: PublicClient,
  sipa: Address,
): Promise<boolean> {
  const code = await publicClient.getCode({ address: sipa })
  return !!code && code !== "0x"
}
