/** The relays that sweep a SIPA: the factory's own call where the rail lists it, else Multicall3. */
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { ISIPAFactoryAbi, SIPAAbi } from "@obsidion/l1-contracts/artifacts.js"
import { DEPLOY_AND_SWEEP_SELECTOR, encodeDeploySIPA } from "@obsidion/l1-contracts/sipa_factory.js"
import { MULTICALL3_ADDRESS } from "@obsidion/l1-contracts/sipa_sweep_call.js"
import { describe, expect, it } from "vitest"
import { decodeFunctionData, multicall3Abi, type Address, type Hex } from "viem"

import { buildClaimFpcPolicy } from "../../../src/feePaymentMethod/claimFpc/claimSponsoredCall.js"
import { relayEntry } from "../../../src/feePaymentMethod/claimFpc/policyEntries.js"
import {
  planSipaSweeps,
  sweepsThroughFactory,
  type SipaSweepShape,
} from "../../../src/services/sipa/sipaSweepRelays.js"

const LEDGER = AztecAddress.fromNumberUnsafe(0x1ed9e7)
const NEW_FACTORY: Address = "0x1111111111111111111111111111111111111111"
const OLD_FACTORY: Address = "0x2222222222222222222222222222222222222222"
const SIPA: Address = "0x3333333333333333333333333333333333333333"
const FEE_JAR: Address = "0x4444444444444444444444444444444444444444"
const DAI: Address = "0x0000000000000000000000000000000000000011"
const USDC: Address = "0x0000000000000000000000000000000000000022"
const USDT: Address = "0x0000000000000000000000000000000000000033"
const AGGREGATE3 = 0x82ad56cb

const policy = await buildClaimFpcPolicy(
  [
    relayEntry(NEW_FACTORY, Number(BigInt(DEPLOY_AND_SWEEP_SELECTOR)), 800_000n),
    relayEntry(MULTICALL3_ADDRESS, AGGREGATE3, 850_000n),
  ],
  LEDGER,
)

const deployArgs = {
  intentHash: `0x${"ab".repeat(32)}` as Hex,
  recoveryCommitment: `0x${"0c".repeat(32)}` as Hex,
  resweepable: true,
}
/** A limit that tells the shapes apart: the token's last byte, then one digit per flag. */
const gasLimit = ({ token, deployed, deployAndSweep }: SipaSweepShape) =>
  BigInt(parseInt(token.slice(-2), 16)) * 100n + (deployed ? 10n : 0n) + (deployAndSweep ? 1n : 0n)

const params = {
  sipa: SIPA,
  deployArgs,
  intentData: "0x1234" as Hex,
  proofs: "0xabcd" as Hex,
  feeJar: FEE_JAR,
  tokens: [DAI, USDC, USDT],
  gasLimit,
  maxRelays: 4,
}

const batchOf = (data: Hex) => {
  const decoded = decodeFunctionData({ abi: multicall3Abi, data })
  if (decoded.functionName !== "aggregate3") throw new Error("not an aggregate3 batch")
  return decoded.args[0]
}
const sweepOf = (data: Hex) => {
  const decoded = decodeFunctionData({ abi: SIPAAbi, data })
  if (decoded.functionName !== "sweep") throw new Error("not a sweep")
  return decoded.args
}

describe("sweepsThroughFactory", () => {
  it("is true only for a factory whose deployAndSweep the rail relays", () => {
    expect(sweepsThroughFactory(policy, NEW_FACTORY)).toBe(true)
    expect(sweepsThroughFactory(policy, OLD_FACTORY)).toBe(false)
    expect(sweepsThroughFactory(policy, MULTICALL3_ADDRESS)).toBe(false)
  })
})

describe("planSipaSweeps", () => {
  it.each([false, true])(
    "asks the factory for one deployAndSweep per token, whether the SIPA has code (%s) or not",
    (deployed) => {
      const plan = planSipaSweeps(policy, { ...params, sipaFactory: NEW_FACTORY, deployed })

      expect(plan.tokens).toEqual([DAI, USDC, USDT])
      expect(plan.relays.map(({ call }) => call.to)).toEqual([
        NEW_FACTORY,
        NEW_FACTORY,
        NEW_FACTORY,
      ])
      const swept = plan.relays.map(({ call }) => {
        const decoded = decodeFunctionData({ abi: ISIPAFactoryAbi, data: call.data })
        expect(decoded.functionName).toBe("deployAndSweep")
        return decoded.args
      })
      expect(swept).toEqual(
        [DAI, USDC, USDT].map((token) => [
          deployArgs.recoveryCommitment,
          true,
          token,
          FEE_JAR,
          "0x1234",
          "0xabcd",
        ]),
      )
      expect(plan.relays.map((relay) => relay.gasLimit)).toEqual(
        [DAI, USDC, USDT].map((token) => gasLimit({ token, deployed, deployAndSweep: true })),
      )
    },
  )

  it("leaves out the tokens the batch has no room for", () => {
    const plan = planSipaSweeps(policy, {
      ...params,
      sipaFactory: NEW_FACTORY,
      deployed: false,
      maxRelays: 2,
    })
    expect(plan.tokens).toEqual([DAI, USDC])
    expect(plan.relays).toHaveLength(2)
  })

  it("sweeps each token of a SIPA with code through its own Multicall3 batch", () => {
    const plan = planSipaSweeps(policy, { ...params, sipaFactory: OLD_FACTORY, deployed: true })

    expect(plan.tokens).toEqual([DAI, USDC, USDT])
    expect(plan.relays.map(({ call }) => call.to)).toEqual(
      [DAI, USDC, USDT].map(() => MULTICALL3_ADDRESS),
    )
    const batches = plan.relays.map(({ call }) => batchOf(call.data))
    expect(batches.map((batch) => batch.length)).toEqual([1, 1, 1])
    expect(batches.map(([sweep]) => [sweep!.target, sweep!.allowFailure])).toEqual(
      [DAI, USDC, USDT].map(() => [SIPA, false]),
    )
    expect(batches.map(([sweep]) => sweepOf(sweep!.callData))).toEqual(
      [DAI, USDC, USDT].map((token) => [token, FEE_JAR, "0x1234", "0xabcd"]),
    )
    expect(plan.relays.map((relay) => relay.gasLimit)).toEqual(
      [DAI, USDC, USDT].map((token) => gasLimit({ token, deployed: true, deployAndSweep: false })),
    )
  })

  it("deploys a SIPA without code and sweeps one token in a single batch, and leaves the rest", () => {
    const plan = planSipaSweeps(policy, { ...params, sipaFactory: OLD_FACTORY, deployed: false })

    expect(plan.tokens).toEqual([DAI])
    expect(plan.relays).toHaveLength(1)
    const [relay] = plan.relays
    expect(relay!.call.to).toBe(MULTICALL3_ADDRESS)
    expect(relay!.gasLimit).toBe(gasLimit({ token: DAI, deployed: false, deployAndSweep: false }))
    const [deploy, sweep] = batchOf(relay!.call.data)
    expect(deploy).toEqual({
      target: OLD_FACTORY,
      allowFailure: false,
      callData: encodeDeploySIPA(deployArgs),
    })
    expect(sweep!.target).toBe(SIPA)
    expect(sweepOf(sweep!.callData)).toEqual([DAI, FEE_JAR, "0x1234", "0xabcd"])
  })

  it("plans nothing for a SIPA that holds nothing, or a batch with no room", () => {
    const empty = { ...params, sipaFactory: NEW_FACTORY, deployed: true }
    expect(planSipaSweeps(policy, { ...empty, tokens: [] })).toEqual({ relays: [], tokens: [] })
    expect(planSipaSweeps(policy, { ...empty, maxRelays: 0 })).toEqual({ relays: [], tokens: [] })
  })
})
