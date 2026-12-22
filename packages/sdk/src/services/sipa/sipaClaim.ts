import type { Address, Hex, PublicClient } from "viem"
import { encodeFunctionData, erc20Abi, multicall3Abi, toFunctionSelector, zeroAddress } from "viem"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { GrumpkinScalar } from "@aztec-labs/foundation/curves/grumpkin"
import { MAX_RPC_LEN } from "@aztec-labs/stdlib/interfaces/api-limit"
import { MerkleTreeId } from "@aztec-labs/stdlib/trees"
import { computeSiloedDepositMessageNullifier } from "@oxide/oxide-lib/deposit_message_hashing.js"
import { encodeDeploySIPA, type SipaDeployArgs } from "@obsidion/l1-contracts/sipa_factory.js"
import {
  encodeIntentDeploySIPA,
  type IntentSipaDeployArgs,
} from "@obsidion/l1-contracts/intent_sipa.js"
import {
  encodeRegistrationProofs,
  type R1InstallArg,
  type SignedTermsArg,
} from "@obsidion/l1-contracts/intent.js"
import { encodeSweep, type SweepArgs } from "@obsidion/l1-contracts/sipa.js"
import type { DomainAuthArg } from "@obsidion/l1-contracts/name_registry.js"
import {
  encodeLegacySipaDeploy,
  encodeLegacySipaRecoverERC20,
  type LegacySipaDeployArgs,
} from "@obsidion/l1-contracts/legacy_sipa.js"
import {
  encodeSipaRecoverERC20,
  encodeSipaRecoverETH,
  type SipaRecoveryArgs,
} from "@obsidion/l1-contracts/sipa_recovery.js"
import { isNativeEth } from "./nativeEth.js"
import { chunkedContractEvents } from "../helpers/l1Logs.js"
import { isIntentDeployArgs } from "./sipaGeneration.js"
import { readSipaRouteFee, type SipaRoute } from "../../oxide/portal/sipaPortalTerms.js"
import { readSipaEvents, type SipaEvent } from "@obsidion/app-client/sipa_event_calls.js"
import type { PrivateEventFilter, Wallet } from "@aztec-labs/aztec.js/wallet"
import { OxideTokenContract } from "@obsidion/contracts"
import type { ObsidionAccount } from "../../obsidion/alpha/account/ObsidionAccount.js"

export type { SipaEvent }

export const MULTICALL3_ADDRESS = "0xcA11bde05977b3631167028862bE2a173976CA11" as Address

const BALANCE_CALLS_PER_MULTICALL = 1_000

export interface SipaDepositClaimScope {
  l2Token: AztecAddress
  masterNullifierHidingKey: GrumpkinScalar
}

export async function readSipaDepositsConsumed(
  node: Pick<AztecNode, "findLeavesIndexes">,
  scope: SipaDepositClaimScope,
  messageHashes: readonly Hex[],
): Promise<boolean[]> {
  const nullifiers = await Promise.all(
    messageHashes.map((hash) =>
      computeSiloedDepositMessageNullifier(
        scope.l2Token as never,
        Fr.fromHexString(hash) as never,
        scope.masterNullifierHidingKey as never,
      ),
    ),
  )
  const batches: (typeof nullifiers)[] = []
  for (let i = 0; i < nullifiers.length; i += MAX_RPC_LEN) {
    batches.push(nullifiers.slice(i, i + MAX_RPC_LEN))
  }
  const found = await Promise.all(
    batches.map((batch) =>
      node.findLeavesIndexes("latest", MerkleTreeId.NULLIFIER_TREE, batch as never),
    ),
  )
  return found.flat().map((leaf) => leaf !== undefined)
}

export async function sipaNullifierHidingKey(
  account: Pick<ObsidionAccount, "getAddress" | "makeDepositSpendMetadataResolver">,
): Promise<GrumpkinScalar> {
  const resolve = await account.makeDepositSpendMetadataResolver()
  return (await resolve(account.getAddress())).masterNullifierHidingKey
}

const SWEEP_MAX_LOOKBACK_BLOCKS = 50_000n

async function sweepScanWindow(
  publicClient: PublicClient,
  fromBlock?: bigint,
  toBlock?: bigint,
): Promise<{ from: bigint; to: bigint }> {
  const to = toBlock ?? (await publicClient.getBlockNumber({ cacheTime: 0 }))
  const from = fromBlock ?? (to > SWEEP_MAX_LOOKBACK_BLOCKS ? to - SWEEP_MAX_LOOKBACK_BLOCKS : 0n)
  return { from, to }
}

export interface SipaFundingTransfer {
  from: Address
  amount: bigint
  blockNumber: bigint
  txHash: Hex
}

export async function readBlockTimeMs(
  publicClient: PublicClient,
  blockNumber: bigint,
): Promise<number | undefined> {
  try {
    return Number((await publicClient.getBlock({ blockNumber })).timestamp) * 1000
  } catch {
    return undefined
  }
}

export async function readFundingTransfers(
  publicClient: PublicClient,
  token: Address,
  sipa: Address,
  fromBlock?: bigint,
  toBlock?: bigint,
): Promise<SipaFundingTransfer[]> {
  const window = await sweepScanWindow(publicClient, fromBlock, toBlock)
  const logs = await chunkedContractEvents(
    publicClient,
    { address: token, abi: erc20Abi, eventName: "Transfer", args: { to: sipa } },
    window.from,
    window.to,
  )
  return logs.map(toFundingTransfer)
}

function toFundingTransfer(log: unknown): SipaFundingTransfer {
  const { args, blockNumber, transactionHash } = log as {
    args: { from: Address; value: bigint }
    blockNumber: bigint
    transactionHash: Hex
  }
  return { from: args.from, amount: args.value, blockNumber, txHash: transactionHash }
}

export async function readSipaBalancesMany(
  publicClient: PublicClient,
  sipas: readonly Address[],
  tokens: readonly Address[],
  multicall3: Address = MULTICALL3_ADDRESS,
): Promise<Map<string, Map<string, bigint>>> {
  const reads = sipas.flatMap((sipa) => [
    ...tokens.map((token) => ({
      sipa,
      token,
      address: token,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [sipa],
    })),
    {
      sipa,
      token: zeroAddress,
      address: multicall3,
      abi: multicall3Abi,
      functionName: "getEthBalance",
      args: [sipa],
    },
  ])
  const out = new Map(sipas.map((sipa) => [sipa.toLowerCase(), new Map<string, bigint>()]))
  if (reads.length === 0) return out
  const results = await publicClient.multicall({
    contracts: reads,
    multicallAddress: multicall3,
    allowFailure: true,
    batchSize: BALANCE_CALLS_PER_MULTICALL * 36,
  } as never)
  const answers = results as { status: string; result?: unknown }[]
  reads.forEach(({ sipa, token }, i) => {
    const answer = answers[i]
    if (answer?.status === "success")
      out.get(sipa.toLowerCase())!.set(token.toLowerCase(), answer.result as bigint)
  })
  return out
}

export function readTokenBalanceAt(
  publicClient: PublicClient,
  token: Address,
  holder: Address,
  at: "latest" | bigint,
): Promise<bigint> {
  return publicClient.readContract({
    address: token,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [holder],
    ...(typeof at === "bigint" ? { blockNumber: at } : { blockTag: at }),
  })
}

export async function readSipaDeployedMany(
  publicClient: PublicClient,
  sipas: readonly Address[],
  multicall3: Address = MULTICALL3_ADDRESS,
): Promise<Set<string>> {
  if (sipas.length === 0) return new Set()
  const callData = toFunctionSelector("intentHash()")
  const results = (await publicClient.readContract({
    address: multicall3,
    abi: multicall3Abi,
    functionName: "aggregate3",
    args: [sipas.map((target) => ({ target, allowFailure: true, callData }))],
  } as never)) as readonly { success: boolean; returnData: Hex }[]
  return new Set(
    sipas
      .filter((_, i) => !(results[i]!.success && results[i]!.returnData === "0x"))
      .map((sipa) => sipa.toLowerCase()),
  )
}

export interface SipaHoldingRead {
  sipa: Address
  tokens: readonly Address[]
}

export async function readSipaHoldingsAtHead(
  publicClient: PublicClient,
  holdings: readonly SipaHoldingRead[],
  multicall3: Address = MULTICALL3_ADDRESS,
): Promise<{ timestamp: bigint; balances: Map<string, Map<string, bigint>> }> {
  const reads = holdings.flatMap(({ sipa, tokens }) => [
    ...tokens.map((token) => ({
      sipa,
      token,
      address: token,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [sipa],
    })),
    {
      sipa,
      token: zeroAddress,
      address: multicall3,
      abi: multicall3Abi,
      functionName: "getEthBalance",
      args: [sipa],
    },
  ])
  const results = (await publicClient.multicall({
    contracts: [
      { address: multicall3, abi: multicall3Abi, functionName: "getCurrentBlockTimestamp" },
      ...reads,
    ],
    multicallAddress: multicall3,
    allowFailure: true,
    batchSize: BALANCE_CALLS_PER_MULTICALL * 36,
  } as never)) as { status: string; result?: unknown; error?: unknown }[]
  const [stamp, ...answers] = results
  if (stamp?.status !== "success") throw stamp?.error ?? new Error("block timestamp read failed")
  const balances = new Map(
    holdings.map(({ sipa }) => [sipa.toLowerCase(), new Map<string, bigint>()]),
  )
  reads.forEach(({ sipa, token }, i) => {
    const answer = answers[i]
    if (answer?.status === "success")
      balances.get(sipa.toLowerCase())!.set(token.toLowerCase(), answer.result as bigint)
  })
  return { timestamp: stamp.result as bigint, balances }
}

export interface SipaFundingStatus {
  balance: bigint
  scaledBalance: bigint
  fee: bigint
  sweepable: boolean
}

export async function readSipaFundingStatus(
  publicClient: PublicClient,
  params: {
    sipa: Address
    token: Address
    txAmountCap: bigint
    balanceScale?: bigint
    balance?: bigint
  } & ({ fee: bigint; route?: SipaRoute } | { fee?: undefined; route: SipaRoute }),
): Promise<SipaFundingStatus> {
  const [balance, fee] = await Promise.all([
    params.balance ??
      (isNativeEth(params.token)
        ? publicClient.getBalance({ address: params.sipa })
        : (publicClient.readContract({
            address: params.token,
            abi: erc20Abi,
            functionName: "balanceOf",
            args: [params.sipa],
          } as never) as Promise<bigint>)),
    params.fee !== undefined ? params.fee : readDepositFee(publicClient, params.route),
  ])
  const scaledBalance = balance * (params.balanceScale ?? 1n)
  return {
    balance,
    scaledBalance,
    fee,
    sweepable: scaledBalance > fee && scaledBalance - fee <= params.txAmountCap,
  }
}

export async function readDepositFee(
  publicClient: PublicClient,
  route: SipaRoute,
): Promise<bigint> {
  return (await readSipaRouteFee(publicClient, route)).depositFee
}

export interface SipaSweepCall {
  to: Address
  data: Hex
}

type RecoveryCall = { sipa: Address; token: Address } & (
  | { protocol: "legacy-eoa"; signature: Hex; target: Address; nonce: Hex }
  | ({ protocol: "account" } & SipaRecoveryArgs)
)

export function encodeRecoverCall(params: RecoveryCall): SipaSweepCall {
  if (isNativeEth(params.token)) {
    if (params.protocol === "legacy-eoa")
      throw new Error("ETH recovery needs an account-protocol SIPA")
    return { to: params.sipa, data: encodeSipaRecoverETH(params) }
  }
  return {
    to: params.sipa,
    data:
      params.protocol === "legacy-eoa"
        ? encodeLegacySipaRecoverERC20(params)
        : encodeSipaRecoverERC20(params),
  }
}

type RecoveryDeployment =
  | { protocol: "legacy-eoa"; sipaFactory: Address; args: LegacySipaDeployArgs }
  | { protocol: "account"; sipaFactory: Address; args: SipaDeployArgs | IntentSipaDeployArgs }
  | { protocol: "account"; sipaFactory: Address; deployCall: Hex }

export function buildSipaRecoverCall(params: {
  deployed: boolean
  deployment?: RecoveryDeployment
  recoveries: readonly [RecoveryCall, ...RecoveryCall[]]
  accountInitCode?: Hex
  multicall3?: Address
}): SipaSweepCall {
  const protocol = params.recoveries[0].protocol
  if (params.recoveries.some((r) => r.protocol !== protocol)) {
    throw new Error("All SIPA recoveries in one transaction must use one protocol")
  }
  const calls: { target: Address; allowFailure: boolean; callData: Hex }[] = []
  if (params.accountInitCode) {
    if (protocol !== "account" || !/^0x[0-9a-fA-F]{48,}$/.test(params.accountInitCode)) {
      throw new Error("Account initialization is only valid for account recovery")
    }
    calls.push({
      target: params.accountInitCode.slice(0, 42) as Address,
      allowFailure: false,
      callData: `0x${params.accountInitCode.slice(42)}`,
    })
  }
  if (!params.deployed) {
    const deployment = params.deployment
    if (!deployment || deployment.protocol !== protocol) {
      throw new Error("Matching SIPA recovery and deployment protocols are required")
    }
    calls.push({
      target: deployment.sipaFactory,
      allowFailure: false,
      callData:
        "deployCall" in deployment ? deployment.deployCall : encodeSipaDeploy(deployment.args),
    })
  }
  if (!calls.length && params.recoveries.length === 1)
    return encodeRecoverCall(params.recoveries[0])
  for (const recovery of params.recoveries) {
    const call = encodeRecoverCall(recovery)
    calls.push({ target: call.to, allowFailure: false, callData: call.data })
  }
  return {
    to: params.multicall3 ?? MULTICALL3_ADDRESS,
    data: encodeFunctionData({ abi: multicall3Abi, functionName: "aggregate3", args: [calls] }),
  }
}

export type SipaSweepDeployArgs = SipaDeployArgs | IntentSipaDeployArgs | LegacySipaDeployArgs

function encodeSipaDeploy(args: SipaSweepDeployArgs): Hex {
  if ("recoveryAddress" in args) return encodeLegacySipaDeploy(args)
  return isIntentDeployArgs(args) ? encodeIntentDeploySIPA(args) : encodeDeploySIPA(args)
}

export function buildSipaSweepCall(params: {
  deployed: boolean
  sipaFactory: Address
  sipa: Address
  deployArgs: SipaSweepDeployArgs
  sweepArgs: SweepArgs
  multicall3?: Address
}): SipaSweepCall {
  const sweepData = encodeSweep(params.sweepArgs)
  if (params.deployed) {
    return { to: params.sipa, data: sweepData }
  }
  const calls = [
    {
      target: params.sipaFactory,
      allowFailure: false,
      callData: encodeSipaDeploy(params.deployArgs),
    },
    { target: params.sipa, allowFailure: false, callData: sweepData },
  ]
  return {
    to: params.multicall3 ?? MULTICALL3_ADDRESS,
    data: encodeFunctionData({ abi: multicall3Abi, functionName: "aggregate3", args: [calls] }),
  }
}

export function buildRegistrationSweepCall(params: {
  deployed: boolean
  sipaFactory: Address
  sipa: Address
  deployArgs: SipaSweepDeployArgs
  registrationData: Hex
  consentSig: Hex
  bootstrap: Address
  domainAuth: DomainAuthArg
  signedTerms: SignedTermsArg
  r1Install: R1InstallArg
  token: Address
  relayer: Address
  multicall3?: Address
}): SipaSweepCall {
  return buildSipaSweepCall({
    deployed: params.deployed,
    sipaFactory: params.sipaFactory,
    sipa: params.sipa,
    deployArgs: params.deployArgs,
    sweepArgs: {
      token: params.token,
      relayer: params.relayer,
      intentData: params.registrationData,
      proofs: encodeRegistrationProofs(params),
    },
    multicall3: params.multicall3,
  })
}

export { encodeSweep } from "@obsidion/l1-contracts/sipa.js"
export type { SipaDeployArgs } from "@obsidion/l1-contracts/sipa_factory.js"
export type { SweepArgs } from "@obsidion/l1-contracts/sipa.js"

export type SweepSigStruct = DomainAuthArg
export { EMPTY_SIGNED_TERMS } from "@obsidion/l1-contracts/intent.js"
export type { SignedTermsArg } from "@obsidion/l1-contracts/intent.js"

export function fetchSipaEvents(
  wallet: Pick<Wallet, "getPrivateEvents">,
  token: AztecAddress,
  recipient: AztecAddress,
  filter?: Pick<PrivateEventFilter, "fromBlock" | "toBlock" | "txHash">,
): Promise<SipaEvent[]> {
  return readSipaEvents(wallet, OxideTokenContract.events.SIPA, token, recipient, filter)
}
