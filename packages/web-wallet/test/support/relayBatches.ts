/**
 * A sponsored batch that requests relays, over fakes of what it is built from: the wallet that
 * sends it, the L1 it reads and the rail that pays for it. The sdk and the artifacts are real, so a
 * suite reads the batch back by the contracts' own ABIs.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import {
  decodeEachFromAbi,
  encodeArguments,
  FunctionSelector,
  type AbiDecoded,
  type ContractArtifact,
  type FunctionAbi,
} from "@aztec-labs/stdlib/abi"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import {
  bundledNoticeboard,
  getHardcodedArtifact,
  parseClaimFpcConfig,
  planSponsoredRelays,
  type ClaimSponsorContext,
  type L1Call,
  type ObsidionWallet,
} from "@obsidion/sdk"
import { ISIPAFactoryAbi } from "@obsidion/l1-contracts/artifacts.js"
import {
  decodeFunctionData,
  ExecutionRevertedError,
  zeroAddress,
  type Address,
  type Hex,
  type PublicClient,
} from "viem"
import { claimFpcConfig, fpcArtifact } from "./claimFpcConfig"

export const FPC = AztecAddress.fromStringUnsafe(`0x${"0a".repeat(32)}`)
const ROLLUP = `0x${"70".repeat(20)}`
/** The hash the fake wallet gives every transaction. */
export const TX_HASH = `0x${"0c".repeat(32)}`

/** The latest L2 block's timestamp on the fake node, in seconds: 2033, so a request dated by it is live. */
const CHAIN_NOW = 2_000_000_000n
/** The deadline of a request made at `CHAIN_NOW`: the longest the ledger takes. */
export const RELAY_DEADLINE = 2_000_085_800
/** The deadline of a sign-up's sweep request made at `CHAIN_NOW`: an hour less the margin. */
export const SIGN_UP_RELAY_DEADLINE = 2_000_003_000
/** What the fake L1 answers a quote's reads with: fees in wei, and one AZTEC per ETH. */
const FEES = { baseFee: 4n, priorityFee: 1n, claimBaseFee: 1n, ethPerFeeAsset: 10n ** 12n }

const { config, rails } = parseClaimFpcConfig(claimFpcConfig)
const noticeboardArtifact = await bundledNoticeboard.getArtifactForClass(
  (
    await bundledNoticeboard.getKnownClassIds(DEFAULT_CONTRACTS.noticeboard)
  )[0]!,
  DEFAULT_CONTRACTS.noticeboard,
)

/** The bundled artifacts, as the deployment's contract service serves them. */
export const relayContracts = {
  ...bundledNoticeboard,
  getConfiguredClassId: () => undefined,
  getArtifactForContract: (name: Parameters<typeof getHardcodedArtifact>[0]) =>
    getHardcodedArtifact(name),
}

/**
 * The context of the shipped rail `over.railId`, else of the registered one. It relays any L1 call,
 * with caps far above the fake L1's fees.
 */
export function relaySponsor(over: Partial<ClaimSponsorContext> = {}): ClaimSponsorContext {
  const { railId, name, gate } = rails[over.railId ?? 1]!
  return {
    fpcAddress: FPC,
    fpcArtifact,
    config,
    railId,
    name,
    gate,
    allowance: 500n * 10n ** 18n,
    refillPeriod: 86_400n,
    maxAztecPerGas: 10n ** 15n,
    maxPriorityAztecPerGas: 10n ** 14n,
    maxRelayTip: 250n * 10n ** 18n,
    maxLatencyTip: 0n,
    maxRelayLifetime: 86_400n,
    ...over,
  }
}

/**
 * The L1 a batch reads `sipa` on: the tokens it holds, whether it has code, the address its factory
 * predicts, whether a registration's sweep of it runs, the requests a relayer ran, and the fees a
 * quote reads.
 */
export function relayL1(sipa: Address) {
  const l1 = {
    /** The tokens `sipa` holds, lowercase. */
    held: new Set<string>(),
    /** The held tokens, lowercase, of which it holds too little to register. */
    short: new Set<string>(),
    /** The ids of the requests a relayer ran. */
    ran: new Set<string>(),
    /** Whether `sipa` has code. */
    deployed: false,
    /** What a factory answers that it would deploy. */
    predicted: sipa,
  }
  const client = {
    getCode: async () => (l1.deployed ? "0x6080" : undefined),
    // The factory's `deployAndSweep`: it reverts unless the token it sweeps pays for the registration.
    call: async ({ data }: { data: Hex }) => {
      const token = String(decodeFunctionData({ abi: ISIPAFactoryAbi, data }).args![2])
      if (!l1.held.has(token.toLowerCase()) || l1.short.has(token.toLowerCase()))
        throw new ExecutionRevertedError()
      return { data: "0x" }
    },
    readContract: async ({ address, functionName }: { address: Address; functionName: string }) =>
      functionName === "balanceOf"
        ? l1.held.has(address.toLowerCase())
          ? 1n
          : 0n
        : functionName === "getEthPerFeeAsset"
        ? FEES.ethPerFeeAsset
        : l1.predicted,
    multicall: async ({ contracts }: { contracts: { args: readonly [Hex] }[] }) =>
      contracts.map(({ args: [requestId] }) =>
        l1.ran.has(requestId) ? ([`0x${"5e".repeat(20)}`, 1n] as const) : [zeroAddress, 0n],
      ),
    getBlock: async () => ({ baseFeePerGas: FEES.baseFee }),
    estimateMaxPriorityFeePerGas: async () => FEES.priorityFee,
    getBlockNumber: async () => 0n,
    // The newest entry is the next block's, which a claim's base fee leaves out.
    getFeeHistory: async () => ({ baseFeePerGas: [FEES.claimBaseFee, FEES.claimBaseFee] }),
  }
  return Object.assign(l1, { client: client as unknown as PublicClient })
}

const CONFIG_FIELDS = encodeArguments(
  fpcArtifact.functions.find(({ name }) => name === "store_config")!,
  [config],
)

/**
 * What a PXE that holds the account's allowance note answers the FPC's reads with: `spendable()` is
 * left on every rail. A fake wallet spreads it in.
 */
export const allowanceReads = (spendable = () => 500n * 10n ** 18n) => ({
  executeUtility: async ({ name }: { name: string }) => {
    const reads: Record<string, () => Fr[]> = {
      has_allowance: () => [Fr.ONE],
      get_allowance: () => [new Fr(spendable())],
      get_config: () => CONFIG_FIELDS,
    }
    const read = reads[name]
    if (!read) throw new Error(`the fake PXE does not answer ${name}`)
    return { result: read(), offchainEffects: [], anchorBlockTimestamp: CHAIN_NOW }
  },
})

/** What the fake wallet took: the batch and the options it was sent with. */
export interface SentBatchInput {
  payload: {
    calls: { name: string; args: Fr[] }[]
    extraHashedArgs: { values: Fr[] }[]
  }
  options: Record<string, unknown>
}

/**
 * A wallet whose PXE holds every contract, a full allowance and no event, and whose node dates a
 * request at `CHAIN_NOW`. Its `sendTx` awaits the caller's `onTxHash`, as the wallet does before the node
 * takes a transaction.
 */
export function relayWallet(over: object = {}) {
  const sent: SentBatchInput[] = []
  const wallet = {
    networkId: "0xnet",
    pxe: {
      getContractArtifact: async () => ({}),
      getContractInstance: async () => ({ originalContractClassId: Fr.ONE }),
    },
    getPrivateEvents: async () => [],
    ...allowanceReads(),
    atAnchor: async (read: () => Promise<unknown>) => ({ value: await read(), anchorBlock: 0 }),
    node: {
      getL1ContractAddresses: async () => ({ rollupAddress: EthAddress.fromString(ROLLUP) }),
      getBlockData: async () => ({ header: { globalVariables: { timestamp: CHAIN_NOW } } }),
    },
    sendTx: async (
      payload: SentBatchInput["payload"],
      options: { onTxHash?: (txHash: string) => Promise<void> } & Record<string, unknown>,
    ) => {
      await options.onTxHash?.(TX_HASH)
      sent.push({ payload, options })
      return { receipt: { txHash: { toString: () => TX_HASH } } }
    },
    ...over,
  }
  return { wallet: wallet as unknown as ObsidionWallet, sent }
}

/** A decoded value as plain data: an address, a selector or a field as its hex string. */
const plain = (value: AbiDecoded | undefined): unknown =>
  value instanceof AztecAddress ||
  value instanceof EthAddress ||
  value instanceof FunctionSelector ||
  value instanceof Fr
    ? value.toString()
    : Array.isArray(value)
    ? value.map(plain)
    : typeof value === "object"
    ? Object.fromEntries(Object.entries(value).map(([name, field]) => [name, plain(field)]))
    : value

/** `args` by the names of `abi`'s parameters. */
const named = (abi: FunctionAbi, args: Fr[]): Record<string, unknown> =>
  Object.fromEntries(
    decodeEachFromAbi(
      abi.parameters.map(({ type }) => type),
      args,
    ).map((value, i) => [abi.parameters[i]!.name, plain(value)]),
  )

/** Every function of `artifacts`, by its selector. */
async function bySelector(artifacts: ContractArtifact[]): Promise<Map<string, FunctionAbi>> {
  const functions = artifacts.flatMap((artifact) => artifact.functions)
  const selectors = await Promise.all(
    functions.map((abi) => FunctionSelector.fromNameAndParameters(abi.name, abi.parameters)),
  )
  return new Map(functions.map((abi, i) => [selectors[i]!.toString(), abi]))
}

/** The functions a batch of these suites calls: the FPC's, the token's and the Noticeboard's. */
const FUNCTIONS = await bySelector([
  fpcArtifact,
  await getHardcodedArtifact(DEFAULT_CONTRACTS.oxideToken),
  noticeboardArtifact,
])

/** One call of a batch, by its contract's ABI. */
export interface SentCall {
  /** The contract called. */
  to: string
  /** The function called; `relay` for any of the FPC's relay forwarders, which differ in size alone. */
  name: string
  args: Record<string, unknown>
}

/** The L1 call a relay request names, and what the request offers for it. */
export interface SentRelay {
  /** The L1 contract a relayer calls, lowercase. */
  to: string
  selector: number
  /** The length and the hash of the call's arguments, which name them on the ledger. */
  argsLen: number
  argsHash: bigint
  gasLimit: bigint
  /** The L1 time after which no relayer can run it, in seconds. */
  deadline: number
}

export interface SentBatch {
  /** `subscribe` when the batch opens the allowance, else `sponsor`. */
  entrypoint: string
  /** The rail's gate and what the batch shows it, when the batch subscribes. */
  gate?: { name: string; args: Record<string, unknown> }
  /** The account whose allowance pays. */
  user: string
  /** What the relay requests take of the allowance, in AZTEC base units. */
  charge: bigint
  calls: SentCall[]
  /** The relay requests among `calls`, in order. */
  relays: SentRelay[]
}

const RELAY_FORWARDER = /^relay_\d+_fields$/

/** What a `subscribe` on rail `railId` shows its gate: the arguments it carries last. */
function gateOf(railId: number, { extraHashedArgs }: SentBatchInput["payload"]): SentBatch["gate"] {
  const name = `_gate_${rails[railId]!.gate.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)}`
  const abi = fpcArtifact.functions.find((fn) => fn.name === name)
  if (!abi) throw new Error(`the FPC has no ${name}`)
  return { name, args: named(abi, extraHashedArgs.at(-1)!.values) }
}

function relayOf(args: Record<string, unknown>): SentRelay {
  const params = args.params as Record<string, bigint | string>
  return {
    to: String(params.target).toLowerCase(),
    selector: Number(params.selector),
    argsLen: Number(params.args_len),
    argsHash: BigInt(params.args_hash!),
    gasLimit: BigInt(params.gas_limit!),
    deadline: Number(params.deadline),
  }
}

/** What `sent` carries: its entrypoint, and each call the FPC makes for it. */
export function sentBatch({ payload }: SentBatchInput): SentBatch {
  const [entrypoint] = payload.calls
  if (!entrypoint) throw new Error("the batch has no entrypoint call")
  const abi = fpcArtifact.functions.find(({ name }) => name === entrypoint.name)
  if (!abi) throw new Error(`the FPC has no ${entrypoint.name}`)
  const args = named(abi, entrypoint.args)
  const slots = args.calls as { target_address: string; function_selector: string }[]
  const calls = slots.flatMap((slot, i): SentCall[] => {
    // The FPC skips a slot with no target.
    if (slot.target_address === AztecAddress.ZERO.toString()) return []
    const called = FUNCTIONS.get(slot.function_selector)
    if (!called) throw new Error(`no known function has selector ${slot.function_selector}`)
    return [
      {
        to: slot.target_address,
        name: RELAY_FORWARDER.test(called.name) ? "relay" : called.name,
        args: named(called, payload.extraHashedArgs[i]!.values),
      },
    ]
  })
  return {
    entrypoint: entrypoint.name,
    ...(entrypoint.name === "subscribe" && { gate: gateOf(Number(args.rail_id), payload) }),
    user: String(args.user),
    charge: BigInt(args.charge as bigint),
    calls,
    relays: calls.filter(({ name }) => name === "relay").map(({ args }) => relayOf(args)),
  }
}

/** `call` as a relay request on `sponsor`'s rail names it. */
export async function relayedCall(
  sponsor: ClaimSponsorContext,
  call: L1Call,
): Promise<Pick<SentRelay, "to" | "selector" | "argsLen" | "argsHash">> {
  const { calls } = await planSponsoredRelays(sponsor, { inputs: FEES, chainNow: CHAIN_NOW }, [
    { call, gasLimit: 1n },
  ])
  const forwarder = calls[0]!
  const abi = fpcArtifact.functions.find(({ name }) => name === forwarder.name)!
  const { to, selector, argsLen, argsHash } = relayOf(named(abi, forwarder.args))
  return { to, selector, argsLen, argsHash }
}
