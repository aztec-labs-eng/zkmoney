import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { AcrossAdapterAbi } from "@obsidion/l1-contracts/artifacts.js"
import { MAINNET_DAI } from "@obsidion/l1-contracts/deposit_tokens.js"
import { decodeFunctionData, getAddress, type Address, type Hex } from "viem"
import { assertRouteOnExecutor } from "../../../src/oxide/holdings/holdingDeployment.js"
import {
  buildExecutorBridgeOut,
  type ExecutorBridgeOutArgs,
} from "../../../src/oxide/withdrawal/executorBridgeOut.js"
import { decodeWithdrawalMemo } from "../../../src/services/withdrawal/withdrawalMemo.js"

const at = (n: number) => getAddress(`0x${n.toString(16).padStart(40, "0")}`)
const ADAPTERS = { makerPsm: at(0xa1), curve: at(0xa2), across: at(0xa3) }
const DEPLOYMENT = {
  executor: { id: "fea-multistep-v6", address: at(0xe0), adapters: ADAPTERS },
  portal: at(0xb0),
  token: MAINNET_DAI.toString() as Address,
  feeJar: at(0x6a),
}
const RECOVERY = at(0x7e)
const RECIPIENT = at(0x5e)
const NONCE = `0x${"9a".repeat(32)}` as Hex
const FEE = 10n ** 17n

const args = (token: "USDC" | "USDT"): ExecutorBridgeOutArgs => ({
  token,
  chainId: 42_161,
  recipient: RECIPIENT,
  acrossFee: 120_000n,
  conversionMinOut: 98_000_000n,
  from: AztecAddress.ZERO,
  amount: 100n * 10n ** 18n,
  proverTip: 10n ** 16n,
  relayerTip: 10n ** 18n,
  fee: FEE,
  recovery: { salt: Fr.random(), account: RECOVERY },
  nonce: NONCE,
})

describe("buildExecutorBridgeOut", () => {
  it.each([
    ["USDC", ADAPTERS.makerPsm],
    ["USDT", ADAPTERS.curve],
  ] as const)(
    "pays the fee jar, converts DAI to %s and deposits it on Across, refunding the recovery account",
    (token, conversion) => {
      const { operation, payload } = buildExecutorBridgeOut(DEPLOYMENT, args(token))
      expect(payload.transfers).toEqual([{ amount: FEE, recipient: DEPLOYMENT.feeJar }])
      expect(payload.steps.map((step) => step.target)).toEqual([conversion, ADAPTERS.across])
      const { args: deposit } = decodeFunctionData({
        abi: AcrossAdapterAbi,
        data: payload.steps[1]!.data,
      })
      expect(deposit[0]).toMatchObject({
        destinationChainId: 42_161n,
        recipient: RECIPIENT,
        fee: 120_000n,
        depositor: RECOVERY,
      })
      expect(decodeWithdrawalMemo(operation.recoveryMemo!)).toEqual({
        executorBridge: { nonce: NONCE },
      })
      expect(() =>
        assertRouteOnExecutor(
          { executor: DEPLOYMENT.executor.address, payload },
          DEPLOYMENT.executor,
          DEPLOYMENT.feeJar,
        ),
      ).not.toThrow()
    },
  )

  it("refuses a chain Across has no route to", () => {
    expect(() => buildExecutorBridgeOut(DEPLOYMENT, { ...args("USDC"), chainId: 9 })).toThrow(
      /no USDC route/,
    )
  })
})
