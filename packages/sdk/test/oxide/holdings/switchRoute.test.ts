import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { ConversionKind, ExecutorHolding } from "@obsidion/core/oxide"
import { getAddress } from "viem"
import type { Address, Hex } from "viem"
import { HOLDING_ADAPTERS } from "../../../src/oxide/holdings/adapters.js"
import { PSM_MAINNET } from "../../../src/oxide/holdings/conversions/psm.js"
import {
  assertRouteOnExecutor,
  readHoldingRoute,
} from "../../../src/oxide/holdings/holdingDeployment.js"
import { readVaultMove } from "../../../src/oxide/holdings/moveBurns.js"
import {
  assertSwitchFits,
  buildSwitch,
  compileSwitch,
} from "../../../src/oxide/holdings/switchRoute.js"
import type { SwitchArgs } from "../../../src/oxide/holdings/switchRoute.js"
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
const ASSET: Record<string, Address> = { None: DAI, DaiUsds: USDS, Psm: USDC }
const COMMITMENT = `0x${"01".repeat(32)}` as Hex
const NONCE = `0x${"02".repeat(32)}` as Hex
/** The memo every vault move's burn carries. */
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
      [`${VAULT_A}.asset`]: ASSET[a],
      [`${VAULT_B}.asset`]: ASSET[b],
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

const switchRoutes = async (a: ConversionKind, b: ConversionKind) => {
  const client = chain(a, b) as never
  return {
    from: await readHoldingRoute(client, HOLDING_ADAPTERS, holding(a, VAULT_A, PORTAL_A)),
    to: await readHoldingRoute(client, HOLDING_ADAPTERS, holding(b, VAULT_B, PORTAL_B)),
  }
}

const switchArgs = (over: Partial<SwitchArgs> = {}): SwitchArgs => ({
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

describe("compileSwitch", () => {
  it("runs the source's steps out, then the destination's steps in, into its held portal", async () => {
    const { from, to } = await switchRoutes("DaiUsds", "Psm")
    expect(compileSwitch(from, to, switchArgs()).calls).toEqual([
      { target: ERC4626_ADAPTER, call: "erc4626Redeem" },
      { target: SKY_CONVERTER_ADAPTER, call: "usdsToDai" },
      { target: MAKER_PSM_ADAPTER, call: "psmBuyGem" },
      { target: ERC4626_ADAPTER, call: "erc4626Deposit" },
      { target: PORTAL_DEPOSIT_ADAPTER, call: "portalDeposit" },
    ])
    const back = await switchRoutes("Psm", "DaiUsds")
    expect(compileSwitch(back.from, back.to, switchArgs()).calls).toEqual([
      { target: ERC4626_ADAPTER, call: "erc4626Redeem" },
      { target: UNISWAP_V3_ADAPTER, call: "uniswapV3ExactIn" },
      { target: SKY_CONVERTER_ADAPTER, call: "daiToUsds" },
      { target: ERC4626_ADAPTER, call: "erc4626Deposit" },
      { target: PORTAL_DEPOSIT_ADAPTER, call: "portalDeposit" },
    ])
  })

  it("skips both conversions between two vaults of one asset", async () => {
    for (const kind of ["DaiUsds", "Psm"] as const) {
      const { from, to } = await switchRoutes(kind, kind)
      expect(compileSwitch(from, to, switchArgs()).calls).toEqual([
        { target: ERC4626_ADAPTER, call: "erc4626Redeem" },
        { target: ERC4626_ADAPTER, call: "erc4626Deposit" },
        { target: PORTAL_DEPOSIT_ADAPTER, call: "portalDeposit" },
      ])
    }
  })

  it("refuses a switch into the same vault, or onto another executor", async () => {
    const { from, to } = await switchRoutes("None", "None")
    expect(() => compileSwitch(from, from, switchArgs())).toThrow(
      expect.objectContaining({ code: "move.routeMismatch" }),
    )
    const elsewhere = { ...to, deployment: { ...to.deployment, executor: address(0xe2) } }
    expect(() => compileSwitch(from, elsewhere, switchArgs())).toThrow(
      expect.objectContaining({ code: "move.routeMismatch" }),
    )
  })
})

describe("buildSwitch", () => {
  it("burns the source's shares to the executor, on its adapters, and reads back as a move into the destination", async () => {
    const { from, to } = await switchRoutes("None", "Psm")
    const built = buildSwitch(from, to, switchArgs())
    expect(built.operation.executor.toString()).toBe(EXECUTOR.toLowerCase())
    expect(() =>
      assertRouteOnExecutor({ executor: EXECUTOR, payload: built.payload }, MULTI_STEP),
    ).not.toThrow()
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

  it("refuses a switch whose recovery data outgrows a sponsored withdrawal", async () => {
    const { from, to } = await switchRoutes("None", "None")
    const long = Buffer.alloc(2_000)
    expect(() => buildSwitch(from, to, switchArgs({ recoveryMemo: long }))).toThrow(
      expect.objectContaining({ code: "move.routeTooLong" }),
    )
    expect(() => assertSwitchFits(from, to, long)).toThrow(
      expect.objectContaining({ code: "move.routeTooLong" }),
    )
    expect(() => assertSwitchFits(from, to, MEMO)).not.toThrow()
  })
})
