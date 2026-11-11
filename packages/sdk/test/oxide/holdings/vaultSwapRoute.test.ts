// Spike (Phase 6): what a vault-to-vault swap's burn costs for each pair of conversions.
import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { ConversionKind, ExecutorHolding } from "@obsidion/core/oxide"
import { getAddress } from "viem"
import type { Address, Hex } from "viem"
import {
  KIND_BY_ANY,
  buildClaimFpcPolicy,
} from "../../../src/feePaymentMethod/claimFpc/claimSponsoredCall.js"
import {
  CLAIM_FPC_BATCH_CAPS,
  claimFpcBatchGas,
  claimFpcSponsoredFee,
} from "../../../src/feePaymentMethod/claimFpc/gas/claimFpcBatchGas.js"
import {
  MAX_WITHDRAWAL_RECOVERY_CHUNKS,
  worstWithdrawMarginal,
} from "../../../src/feePaymentMethod/claimFpc/gas/claimFpcGasModel.js"
import { HOLDING_ADAPTERS } from "../../../src/oxide/holdings/adapters.js"
import { PSM_MAINNET } from "../../../src/oxide/holdings/conversions/psm.js"
import {
  assertRouteOnExecutor,
  readHoldingRoute,
} from "../../../src/oxide/holdings/holdingDeployment.js"
import { readVaultMove } from "../../../src/oxide/holdings/moveBurns.js"
import { buildMove } from "../../../src/oxide/holdings/moveRoute.js"
import { buildVaultSwap, compileVaultSwap } from "../../../src/oxide/holdings/vaultSwapRoute.js"
import type { VaultSwapArgs } from "../../../src/oxide/holdings/vaultSwapRoute.js"
import { buildSponsoredTeeOperation } from "../../../src/services/tee/sponsoredTeeOperation.js"
import { encodeWithdrawalMemo } from "../../../src/services/withdrawal/withdrawalMemo.js"
import {
  DAI,
  ERC4626_ADAPTER,
  EXECUTOR,
  MAKER_PSM_ADAPTER,
  MULTI_STEP,
  PORTAL_DEPOSIT_ADAPTER,
  SKY_CONVERTER_ADAPTER,
  UNISWAP_V3_ADAPTER,
  USDC,
  USDS,
  vaultHolding,
} from "./holdingFixtures.js"

const address = (n: number): Address => getAddress(`0x${n.toString(16).padStart(40, "0")}`)
const VAULT_A = address(0x7a0a)
const VAULT_B = address(0x7a0b)
const PORTAL_A = address(0x900a)
const PORTAL_B = address(0x900b)
const PSM = getAddress(PSM_MAINNET.litePsm)
const KINDS = ["None", "DaiUsds", "Psm"] as const satisfies readonly ConversionKind[]
const ASSET: Record<(typeof KINDS)[number], Address> = { None: DAI, DaiUsds: USDS, Psm: USDC }
const COMMITMENT = `0x${"01".repeat(32)}` as Hex
const NONCE = `0x${"02".repeat(32)}` as Hex
/** The memo a vault move's burn carries today. */
const MEMO = encodeWithdrawalMemo({ vaultMove: { nonce: NONCE } })

const holding = (kind: ConversionKind, vault: Address, portal: Address): ExecutorHolding => {
  const base = vaultHolding(kind)
  return { ...base, held: { ...base.held, underlying: vault, token: vault, portal } }
}

/** A chain with both vaults, Sky's converter and the PSM. */
const chain = (a: ConversionKind, b: ConversionKind) => ({
  getChainId: async () => 1,
  simulateBlocks: async () => {
    throw new Error("unexpected simulateBlocks")
  },
  getBlock: async () => {
    throw new Error("unexpected getBlock")
  },
  readContract: async (read: { address: Address; functionName: string }) => {
    const answers: Record<string, unknown> = {
      [`${VAULT_A}.asset`]: ASSET[a as keyof typeof ASSET],
      [`${VAULT_B}.asset`]: ASSET[b as keyof typeof ASSET],
      [`${SKY_CONVERTER_ADAPTER}.DAI`]: DAI,
      [`${SKY_CONVERTER_ADAPTER}.USDS`]: USDS,
      [`${PSM}.dai`]: DAI,
      [`${PSM}.gem`]: USDC,
      [`${PSM}.to18ConversionFactor`]: 10n ** 12n,
    }
    const answer = answers[`${read.address}.${read.functionName}`]
    if (answer === undefined) throw new Error(`unexpected ${read.functionName} on ${read.address}`)
    return answer
  },
})

const routes = async (a: ConversionKind, b: ConversionKind) => {
  const client = chain(a, b) as never
  return {
    from: await readHoldingRoute(client, HOLDING_ADAPTERS, holding(a, VAULT_A, PORTAL_A)),
    to: await readHoldingRoute(client, HOLDING_ADAPTERS, holding(b, VAULT_B, PORTAL_B)),
  }
}

const args = (over: Partial<VaultSwapArgs> = {}): VaultSwapArgs => ({
  redeemMinOut: 5n,
  baseMinOut: 6n,
  assetMinOut: 7n,
  minOut: 8n,
  recipientCommitment: COMMITMENT,
  from: AztecAddress.fromNumberUnsafe(2),
  amount: 10n ** 21n,
  proverTip: 0n,
  relayerTip: 10n ** 18n,
  recovery: { salt: new Fr(3n), account: `0x${"0a".repeat(20)}` as Address },
  recoveryMemo: MEMO,
  ...over,
})

const interaction = (name: string) => ({ request: async () => ({ calls: [{ name }] }) } as never)
/** Names each broadcast by its size tier, as the real Broadcaster does. */
const tiered = { methods: new Proxy({}, { get: (_, method) => () => interaction(String(method)) }) }
const accountCall = { call: { name: "authorize_intents" }, classWitness: { leaf: 0 } }

/** The calls of the sponsored batch that carries `operation`, with the account call. */
async function batchCalls(operation: unknown): Promise<{ name: string }[]> {
  let inner: { name: string }[] = []
  const policy = await buildClaimFpcPolicy([
    { kind: KIND_BY_ANY, target: Fr.ZERO, selector: Fr.ZERO, max_fee: 1n },
  ])
  await buildSponsoredTeeOperation(
    { wallet: {}, node: {} } as never,
    {
      fpcAddress: AztecAddress.fromNumberUnsafe(1),
      fpcArtifact: {},
      railId: 0,
      policy,
      user: AztecAddress.fromNumberUnsafe(2),
      tokenContract: { address: AztecAddress.fromNumberUnsafe(3) },
      signer: {},
      operations: [
        {
          ...(operation as object),
          finalizationRequestBroadcastParams: {
            broadcaster: tiered,
            portal: EthAddress.fromString(PORTAL_A),
            payoutToken: EthAddress.fromString(VAULT_A),
          },
        },
      ],
      buildOperationCall: () => interaction("withdraw"),
      operationClassWitnesses: [undefined],
      accountCall,
      plainWithdrawal: { executor: EthAddress.fromNumber(0xe0), fee: 0n },
    } as never,
    {
      buildClaimSponsorPayload: async (opts: { innerCalls: { name: string }[] }) => {
        inner = opts.innerCalls
        return {}
      },
      buildClaimSubscribePayload: async () => ({}),
      claimFpcSponsoredFee,
    } as never,
  )
  return [...inner, { name: "publish_da" }]
}

/** The model's gas for the batch, with the burn at `chunks` even past the per-call budget. */
function batchGas(calls: { name: string }[], chunks: number) {
  const budgeted = Math.min(chunks, MAX_WITHDRAWAL_RECOVERY_CHUNKS)
  const batch = claimFpcBatchGas(
    calls.map((call) => (call.name === "withdraw" ? { ...call, recoveryChunks: budgeted } : call)),
  )
  const [at, capped] = [worstWithdrawMarginal(chunks), worstWithdrawMarginal(budgeted)]
  return {
    daGas: batch.daGas + at.daGas - capped.daGas,
    l2Gas: batch.l2Gas + at.l2Gas - capped.l2Gas,
  }
}

interface Row {
  pair: string
  steps: number
  chunks: number
  payloadBytes: number
  tier: string
  marginal: { daGas: number; l2Gas: number }
  batch: { daGas: number; l2Gas: number }
}

async function measure(a: ConversionKind, b: ConversionKind, direct = false): Promise<Row> {
  const { from, to } = await routes(a, b)
  const built = buildVaultSwap(from, to, args({ direct }))
  const calls = await batchCalls(built.operation)
  return {
    pair: `${a} -> ${b}${direct ? " (direct)" : ""}`,
    steps: built.calls.length,
    chunks: built.recoveryChunks,
    payloadBytes: built.operation.userPayload.length,
    tier: calls.find((call) => call.name.startsWith("broadcast_"))!.name,
    marginal: worstWithdrawMarginal(built.recoveryChunks),
    batch: batchGas(calls, built.recoveryChunks),
  }
}

describe("compileVaultSwap", () => {
  it("runs the source's steps out, then the destination's steps in, into its held portal", async () => {
    const { from, to } = await routes("DaiUsds", "Psm")
    expect(compileVaultSwap(from, to, args()).calls).toEqual([
      { target: ERC4626_ADAPTER, call: "erc4626Redeem" },
      { target: SKY_CONVERTER_ADAPTER, call: "usdsToDai" },
      { target: MAKER_PSM_ADAPTER, call: "psmBuyGem" },
      { target: ERC4626_ADAPTER, call: "erc4626Deposit" },
      { target: PORTAL_DEPOSIT_ADAPTER, call: "portalDeposit" },
    ])
    const back = await routes("Psm", "DaiUsds")
    expect(compileVaultSwap(back.from, back.to, args()).calls).toEqual([
      { target: ERC4626_ADAPTER, call: "erc4626Redeem" },
      { target: UNISWAP_V3_ADAPTER, call: "uniswapV3ExactIn" },
      { target: SKY_CONVERTER_ADAPTER, call: "daiToUsds" },
      { target: ERC4626_ADAPTER, call: "erc4626Deposit" },
      { target: PORTAL_DEPOSIT_ADAPTER, call: "portalDeposit" },
    ])
  })

  it("redeems into the deposit with no conversion for two vaults of one asset, when direct", async () => {
    const { from, to } = await routes("Psm", "Psm")
    expect(compileVaultSwap(from, to, args({ direct: true })).calls).toEqual([
      { target: ERC4626_ADAPTER, call: "erc4626Redeem" },
      { target: ERC4626_ADAPTER, call: "erc4626Deposit" },
      { target: PORTAL_DEPOSIT_ADAPTER, call: "portalDeposit" },
    ])
    const mixed = await routes("Psm", "None")
    expect(() => compileVaultSwap(mixed.from, mixed.to, args({ direct: true }))).toThrow(
      expect.objectContaining({ code: "move.routeMismatch" }),
    )
  })

  it("refuses a swap into the same vault", async () => {
    const { from } = await routes("None", "None")
    expect(() => compileVaultSwap(from, from, args())).toThrow(
      expect.objectContaining({ code: "move.routeMismatch" }),
    )
  })
})

describe("buildVaultSwap", () => {
  it("burns the source's shares to the executor, on its adapters, and reads back as a move into the destination", async () => {
    const { from, to } = await routes("None", "Psm")
    const built = buildVaultSwap(from, to, args())
    expect(built.operation.executor.toString()).toBe(EXECUTOR.toLowerCase())
    expect(() =>
      assertRouteOnExecutor({ executor: EXECUTOR, payload: built.payload }, MULTI_STEP),
    ).not.toThrow()
    // Today's replay reads only the last step: the swap looks like a move into the destination.
    const read = readVaultMove(
      {
        finalizationData: {
          executor: built.operation.executor,
          amount: built.operation.amount,
          userPayload: built.operation.userPayload,
        },
        memo: built.operation.recoveryMemo,
      } as never,
      [EXECUTOR],
    )
    expect(read).toEqual({
      amount: 10n ** 21n,
      nonce: NONCE,
      destination: PORTAL_B,
      recipientCommitment: COMMITMENT,
    })
  })
})

describe("a swap's burn, pair by pair", () => {
  it("measures the steps, recovery chunks and sponsored batch gas of each pair", async () => {
    const rows: Row[] = []
    for (const a of KINDS) for (const b of KINDS) rows.push(await measure(a, b))
    for (const kind of KINDS) rows.push(await measure(kind, kind, true))
    const moves: Row[] = []
    for (const kind of KINDS) {
      const { from } = await routes(kind, kind)
      for (const direction of ["in", "out"] as const) {
        const built = buildMove(from, {
          ...args(),
          direction,
          conversionMinOut: 6n,
        })
        const calls = await batchCalls(built.operation)
        moves.push({
          pair: `${kind} ${direction} (a move today)`,
          steps: built.calls.length,
          chunks: built.recoveryChunks,
          payloadBytes: built.operation.userPayload.length,
          tier: calls.find((call) => call.name.startsWith("broadcast_"))!.name,
          marginal: worstWithdrawMarginal(built.recoveryChunks),
          batch: batchGas(calls, built.recoveryChunks),
        })
      }
    }
    const line = (r: Row) =>
      `| ${r.pair} | ${r.steps} | ${r.chunks} | ${r.payloadBytes} | ${r.tier} | ` +
      `${r.marginal.daGas} / ${r.marginal.l2Gas} | ${r.batch.daGas} / ${r.batch.l2Gas} |`
    console.log(
      [
        "| pair | steps | chunks | payload bytes | release broadcast | withdraw marginal DA / L2 | batch DA / L2 |",
        "| --- | --- | --- | --- | --- | --- | --- |",
        ...[...rows, ...moves].map(line),
        `| caps | | ${MAX_WITHDRAWAL_RECOVERY_CHUNKS} | | | | ` +
          `${CLAIM_FPC_BATCH_CAPS.daGas} / ${CLAIM_FPC_BATCH_CAPS.l2Gas} |`,
      ].join("\n"),
    )
    expect(Object.fromEntries(rows.map((r) => [r.pair, [r.steps, r.chunks]]))).toEqual({
      "None -> None": [3, 5],
      "None -> DaiUsds": [4, 5],
      "None -> Psm": [4, 6],
      "DaiUsds -> None": [4, 5],
      "DaiUsds -> DaiUsds": [5, 6],
      "DaiUsds -> Psm": [5, 6],
      "Psm -> None": [4, 6],
      "Psm -> DaiUsds": [5, 7],
      "Psm -> Psm": [5, 7],
      "None -> None (direct)": [3, 5],
      "DaiUsds -> DaiUsds (direct)": [3, 5],
      "Psm -> Psm (direct)": [3, 5],
    })
    for (const row of rows) {
      expect(row.batch.daGas).toBeLessThanOrEqual(CLAIM_FPC_BATCH_CAPS.daGas)
      expect(row.batch.l2Gas).toBeLessThanOrEqual(CLAIM_FPC_BATCH_CAPS.l2Gas)
    }
  })
})
