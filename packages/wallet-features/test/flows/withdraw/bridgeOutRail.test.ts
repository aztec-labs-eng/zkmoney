// A bridge-out runs on the deployment's MultiStepExecutor, paying the fee jar.
import { describe, expect, it, vi } from "vitest"
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { WITHDRAWAL_FEES } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { WalletError } from "@obsidion/front-core/headless"
import { bridgeRefundEscrowAddress } from "@obsidion/sdk"
import { getAddress } from "viem"
import { planBridgeLeg } from "../../../src/flows/withdraw/bridgeOut"
import { burnSettlement } from "../../../src/flows/withdraw/withdrawGateway"
import {
  acrossBridgeOut,
  bridgeOutRail,
  quoteBridgeOut,
  type BridgeOutPriced,
} from "../../../src/flows/withdraw/bridgeOutQuote"

const at = (n: number) => getAddress(`0x${n.toString(16).padStart(40, "0")}`)
const ADAPTERS = { makerPsm: at(0xa1), curve: at(0xa2), across: at(0xa3) }
const EXECUTOR = {
  id: "fea-multistep-v6",
  address: at(0xe0),
  adapters: ADAPTERS,
  recoveryEscrowFactory: at(0xef),
}
const TUPLE = {
  bridgeKey: "dai",
  portal: at(0xb0),
  token: "0x6B175474E89094C44Da98b954EedeAC495271d0F",
  feeJar: at(0x6a),
} as OxideEnvTuple
const reads = (executor: typeof EXECUTOR | undefined) => ({
  multiStepExecutor: async () => executor,
})

describe("bridgeOutRail", () => {
  it.each([
    [
      "the executor, paying the token's withdrawal fee to the fee jar",
      EXECUTOR,
      {
        fee: WITHDRAWAL_FEES.dai,
        deployment: {
          executor: EXECUTOR,
          portal: TUPLE.portal,
          token: TUPLE.token,
          feeJar: at(0x6a),
        },
      },
    ],
    ["nothing with no executor", undefined, undefined],
    [
      "nothing with an executor without the Across adapter",
      { ...EXECUTOR, adapters: { curve: at(0xa2) } },
      undefined,
    ],
    [
      "nothing with no factory for the escrow a refund waits in",
      { ...EXECUTOR, recoveryEscrowFactory: undefined },
      undefined,
    ],
  ])("takes %s", async (_, executor, rail) => {
    expect(await bridgeOutRail(reads(executor as never), TUPLE)).toEqual(rail)
  })

  it("takes nothing for a token the route does not convert, though it has a fee", async () => {
    const weth = { ...TUPLE, bridgeKey: "weth" }
    expect(WITHDRAWAL_FEES.weth).toBeDefined()
    expect(await bridgeOutRail(reads(EXECUTOR), weth)).toBeUndefined()
  })

  it("lists Across's routes only for a burn the executor bridges out", async () => {
    const base = {
      chainId: 8453,
      name: "Base",
      etaMinutes: 7,
      out: [{ symbol: "USDC", address: at(0xc0) }],
    }
    const config = { features: { across: { apiUrl: "https://across.example", chains: [base] } } }
    const routes = (executor: typeof EXECUTOR | undefined) =>
      acrossBridgeOut({ config, chain: reads(executor) } as never, {
        tupleOf: async () => TUPLE,
        client: () => ({} as never),
      }).routes(TUPLE.l2Token)
    expect((await routes(EXECUTOR)).map((route) => route.chain.chainId)).toEqual([8453])
    expect(await routes(undefined)).toEqual([])
  })

  it("refuses an executor's deployment without a fee jar", async () => {
    await expect(
      bridgeOutRail(reads(EXECUTOR), { ...TUPLE, feeJar: undefined }),
    ).rejects.toMatchObject({
      code: "config.invalid",
    })
  })
})

describe("quoteBridgeOut on the executor", () => {
  const ask = {
    provider: "across" as const,
    l2Token: "0x00",
    chainId: 8453,
    token: "USDC" as const,
    amount: 100n * 10n ** 18n,
    proverTip: 3n,
  }
  const facts = {
    config: { l1ChainId: 1, l1RpcUrl: "http://l1.example", features: {} },
    chain: reads(EXECUTOR),
  } as never

  it("prices the route with the speed's price in the fee cut, and no portal tip", async () => {
    const priceOnExecutor = vi.fn(async () => ({ acrossFee: 1n, minReceived: 2n }))
    const quote = await quoteBridgeOut(facts, TUPLE, ask, priceOnExecutor)
    expect(quote).toEqual({
      acrossFee: 1n,
      minReceived: 2n,
      withdrawalFee: WITHDRAWAL_FEES.dai,
      proverTip: 3n,
    })
    expect(priceOnExecutor).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ executor: EXECUTOR }),
      expect.objectContaining({ amount: ask.amount, proverTip: 0n, fee: WITHDRAWAL_FEES.dai + 3n }),
    )
  })

  it("names the fee, the speed's price and Across's minimum as the floor Across refuses under", async () => {
    const priceOnExecutor = async () => {
      throw new Error("the deposit at the swap floor (1) is below the Across minDeposit (2000000)")
    }
    const refused = await quoteBridgeOut(facts, TUPLE, ask, priceOnExecutor).catch(
      (e: unknown) => e,
    )
    expect(refused).toBeInstanceOf(WalletError)
    expect((refused as WalletError).data).toEqual({
      floor: (WITHDRAWAL_FEES.dai + 3n + 2n * 10n ** 18n).toString(),
    })
  })
})

describe("planBridgeLeg on the executor", () => {
  const recoverer = { account: at(0x5a), secret: "0x09" as never }
  const tuple = { ...TUPLE, l2Token: at(0xc2), plainWithdrawalExecutor: at(0xd0) }
  const DOMAIN = { l1ChainId: 1n }
  /** A session whose node dates a release request and whose L1 answers its quote's reads. */
  const session = {
    wallet: {
      ready: async () => ({
        node: {
          getL1ContractAddresses: async () => ({ rollupAddress: EthAddress.fromString(at(0x70)) }),
          getBlockData: async () => ({
            header: { globalVariables: { timestamp: 2_000_000_000n } },
          }),
        },
      }),
    },
    page: {
      chain: {
        ...reads(EXECUTOR),
        l1Client: () => ({
          getBlock: async () => ({ baseFeePerGas: 4n }),
          estimateMaxPriorityFeePerGas: async () => 1n,
          getBlockNumber: async () => 0n,
          getFeeHistory: async () => ({ baseFeePerGas: [1n, 1n] }),
          readContract: async () => 10n ** 12n,
        }),
        portalDomain: () => ({ read: async () => DOMAIN }),
      },
    },
  } as never
  const leg = (token: "USDC" | "USDT", proverTip = 0n) =>
    planBridgeLeg({ chain: reads(EXECUTOR) as never }, tuple, {
      chain: { chainId: 8453, name: "Base" } as never,
      token,
      quote: {
        acrossFee: 500_000n,
        minReceived: 97_000_000n,
        withdrawalFee: WITHDRAWAL_FEES.dai,
        proverTip,
      } satisfies BridgeOutPriced,
      from: AztecAddress.fromBigIntUnsafe(20n),
      amount: 100n * 10n ** 18n,
      recipient: at(0xb1),
      recoverer,
    })

  it("refunds Across to an escrow the recoverer opens and records the executor that runs it", async () => {
    const planned = await leg("USDC")
    expect(planned.multiStep.executor).toBe(EXECUTOR)
    const refundEscrow = planned.record.bridgeOut!.refundEscrow!
    expect(refundEscrow.factory).toBe(EXECUTOR.recoveryEscrowFactory)
    expect(planned.record.bridgeOut).toMatchObject({
      executor: EXECUTOR.address,
      refundTo: bridgeRefundEscrowAddress(refundEscrow),
      minReceived: "97000000",
    })
    expect(planned.record.bridgeOut).not.toHaveProperty("relayerTip")
  })

  it.each([
    ["USDT", "BRIDGE_OUT_USDT"],
    ["USDC", "BRIDGE_OUT_USDC"],
  ] as const)("names a %s bridge-out's measured release: %s", async (token, measured) => {
    expect((await leg(token)).multiStep.measured).toBe(measured)
  })

  it("settles with the leg's fee, its route's release and a standard release offer", async () => {
    const planned = await leg("USDT")
    const settled = await burnSettlement(session, tuple, at(0xb1), planned)
    expect(settled).toMatchObject({
      withdrawalFee: WITHDRAWAL_FEES.dai,
      proverTip: 0n,
      deployment: { executor: EXECUTOR.address },
      measuredRelease: "BRIDGE_OUT_USDT",
      withdrawal: { multiStep: planned.multiStep, release: { domain: DOMAIN } },
    })
    expect(settled.withdrawal.release.latency).toBeUndefined()
  })
})
