import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { MAINNET_DAI } from "@obsidion/l1-contracts/deposit_tokens.js"
import { getAddress, type Address, type Hex, type PublicClient } from "viem"
import { assertRouteOnExecutor } from "../../../src/oxide/holdings/holdingDeployment.js"
import { buildExecutorBridgeOut } from "../../../src/oxide/withdrawal/executorBridgeOut.js"
import {
  buildExecutorSwap,
  decodeExecutorSwap,
  quoteExecutorSwap,
  type ExecutorSwapArgs,
} from "../../../src/oxide/withdrawal/executorSwap.js"
import { decodeWithdrawalMemo } from "../../../src/services/withdrawal/withdrawalMemo.js"
import { ethFor, FEED, fakePools, usdcFor } from "./fakePools.js"

const at = (n: number) => getAddress(`0x${n.toString(16).padStart(40, "0")}`)
const ADAPTERS = {
  makerPsm: at(0xa1),
  curve: at(0xa2),
  across: at(0xa3),
  uniswapV3: at(0xa4),
  weth: at(0xa5),
}
const DEPLOYMENT = {
  executor: {
    id: "fea-multistep-v6",
    address: at(0xe0),
    adapters: ADAPTERS,
    recoveryEscrowFactory: at(0xef),
  },
  portal: at(0xb0),
  token: MAINNET_DAI.toString() as Address,
  feeJar: at(0x6a),
}
const RECOVERY = at(0x7e)
const RECIPIENT = at(0x5e)
const NONCE = `0x${"9a".repeat(32)}` as Hex
const FEE = 10n ** 17n

const ARGS: ExecutorSwapArgs = {
  from: AztecAddress.ZERO,
  amount: 100n * 10n ** 18n,
  proverTip: 10n ** 16n,
  relayerTip: 10n ** 18n,
  fee: FEE,
  recipient: RECIPIENT,
  minOut: 3n * 10n ** 16n,
  recovery: { salt: Fr.random(), account: RECOVERY },
  nonce: NONCE,
}

describe("buildExecutorSwap", () => {
  it("pays the fee jar, then the PSM, Uniswap V3 and the unwrap to the recipient", () => {
    const { operation, payload } = buildExecutorSwap(DEPLOYMENT, ARGS)
    expect(payload.steps.map((step) => step.target)).toEqual([
      ADAPTERS.makerPsm,
      ADAPTERS.uniswapV3,
      ADAPTERS.weth,
    ])
    expect(decodeExecutorSwap(payload)).toEqual({
      recipient: RECIPIENT,
      minOut: ARGS.minOut,
      fee: FEE,
      wethAdapter: ADAPTERS.weth,
    })
    expect(decodeWithdrawalMemo(operation.recoveryMemo!)).toEqual({
      executorSwap: { nonce: NONCE },
    })
    expect(() =>
      assertRouteOnExecutor(
        { executor: DEPLOYMENT.executor.address, payload },
        DEPLOYMENT.executor,
        DEPLOYMENT.feeJar,
      ),
    ).not.toThrow()
  })

  it("reads a bridge-out's payload as no swap", () => {
    const { payload } = buildExecutorBridgeOut(DEPLOYMENT, {
      ...ARGS,
      token: "USDC",
      chainId: 42_161,
      acrossFee: 120_000n,
      conversionMinOut: 98_000_000n,
    })
    expect(decodeExecutorSwap(payload)).toBeUndefined()
  })
})

describe("quoteExecutorSwap", () => {
  const AMOUNT = 100n * 10n ** 18n
  const PROVER_TIP = 10n ** 16n

  const quote = (client: PublicClient, amount = AMOUNT) =>
    quoteExecutorSwap(client, { feed: FEED }, DEPLOYMENT, {
      amount,
      proverTip: PROVER_TIP,
      fee: FEE,
      recipient: RECIPIENT,
    })

  it("pays the recipient the ETH the pools give for what the fee and both tips leave", async () => {
    const { client, simulated } = fakePools(ADAPTERS)

    const { tip, amountOut } = await quote(client)

    expect(tip.relayerTip).toBeGreaterThan(0n)
    expect(amountOut).toBe(ethFor(usdcFor(AMOUNT - PROVER_TIP - FEE - tip.relayerTip)))
    expect(simulated.at(-1)?.[0]).toEqual({ amount: FEE, recipient: DEPLOYMENT.feeJar })
  })

  it("names no ETH when the release tip takes what the fee and the prover tip leave", async () => {
    const { client } = fakePools(ADAPTERS)
    const { tip } = await quote(client)

    expect(await quote(client, tip.relayerTip + FEE + PROVER_TIP)).toEqual({
      tip: expect.anything(),
    })
  })

  it("refuses with `move.routeUnread` when the release reverts, as for a recipient that takes no ETH", async () => {
    await expect(quote(fakePools(ADAPTERS, { reverts: true }).client)).rejects.toMatchObject({
      code: "move.routeUnread",
    })
  })
})
