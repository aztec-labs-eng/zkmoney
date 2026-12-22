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

export const isSweepRefusal = (e: unknown): e is WalletError =>
  e instanceof WalletError && REFUSALS.has(e.code)

export async function assertSweepCapacity(
  check: (() => Promise<SipaProcessingState | undefined>) | undefined,
): Promise<void> {
  const state = await check?.()
  if (!sipaSweepAllowed(state)) throw new WalletError(BLOCKED[state!.blocker!.kind])
}

export async function submitSweep(channel: L1ExitChannel, to: Address, data: Hex): Promise<Hex> {
  try {
    return await channel.sendTransaction(to, data)
  } catch (err) {
    const kind = classifyPortalCapError(err)
    throw kind ? new WalletError(REFUSED[kind]) : err
  }
}

export function revertedSweepError(
  hash: Hex,
  state: SipaProcessingState | undefined,
  [plain, capacity]: [ErrorCode, ErrorCode],
): WalletError {
  return new WalletError(state?.blocker?.kind === "capacity" ? capacity : plain, undefined, {
    data: { hash },
  })
}

export interface SweepManifest {
  sipaFactory: Address
  forwardingTable: Address
  portal: Address
  rollupVersion: bigint
  token: Address
}

export interface SweepDeps {
  channel: L1ExitChannel
  manifest: SweepManifest
  implementation: Address
  txAmountCap: bigint
  readDeployed: (sipa: Address) => Promise<boolean>
  readFunding: (sipa: Address, token: Address) => Promise<SipaFundingStatus>
  predict: (args: SipaSweepDeployArgs) => Promise<Address>
  store: Pick<SipaDeposits, "apply">
  checkCapacity?: (
    live: Omit<SipaSweepSubject, "sipaAddress">,
  ) => Promise<SipaProcessingState | undefined>
  build?: typeof buildSipaSweepCall
}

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

export async function selfSweepDeposit(record: SipaDeposit, deps: SweepDeps): Promise<Hex> {
  const { manifest } = deps
  if (!record.recipientHash || (!record.recoveryAddress && !record.origin)) {
    throw new WalletError("sweep.detailsPending")
  }
  const token = sweepTokenOf((record.tokenAddress as Address | undefined) ?? manifest.token)
  const funding = await deps.readFunding(record.sipaAddress, token)
  if (funding.balance === 0n) throw emptiedError(!!record.tokenAddress)
  if (!funding.sweepable) {
    throw new WalletError(
      funding.scaledBalance - funding.fee > deps.txAmountCap
        ? BLOCKED["operation-cap"]
        : "sweep.belowFee",
    )
  }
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
  await deps.store.apply(record.sipaAddress, { type: "sweepSent", txHash: hash })
  return hash
}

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

export interface SweepRow {
  rowToken: Address
  decimals: number
  balanceScale: bigint
}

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

export async function readSipaDeployed(
  publicClient: PublicClient,
  sipa: Address,
): Promise<boolean> {
  const code = await publicClient.getCode({ address: sipa })
  return !!code && code !== "0x"
}
