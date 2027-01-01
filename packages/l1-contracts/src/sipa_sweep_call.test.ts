// A sweep is one L1 call: the factory's deployAndSweep, or a Multicall3 batch for a factory without
// it.
import { describe, expect, it } from "vitest"
import { type Address, type Hex, decodeFunctionData, multicall3Abi } from "viem"
import { ISIPAFactoryAbi } from "./artifacts.js"
import { encodeIntentDeploySIPA } from "./intent_sipa.js"
import { encodeLegacySipaDeploy } from "./legacy_sipa.js"
import { encodeSweep } from "./sipa.js"
import { encodeDeploySIPA } from "./sipa_factory.js"
import { MULTICALL3_ADDRESS, buildSipaSweepCall } from "./sipa_sweep_call.js"

const SIPA: Address = "0x1111111111111111111111111111111111111111"
const FACTORY: Address = "0x2222222222222222222222222222222222222222"
const TOKEN: Address = "0x3333333333333333333333333333333333333333"
const FEE_JAR: Address = "0x4444444444444444444444444444444444444444"
const IMPLEMENTATION: Address = "0x5555555555555555555555555555555555555555"
const TABLE: Address = "0x6666666666666666666666666666666666666666"
const INTENT_HASH: Hex = `0x${"ab".repeat(32)}`
const RECOVERY: Hex = `0x${"0c".repeat(32)}`

const sweepArgs = {
  token: TOKEN,
  relayer: FEE_JAR,
  intentData: "0x1234" as Hex,
  proofs: "0x" as Hex,
}
const cloneArgs = { intentHash: INTENT_HASH, recoveryCommitment: RECOVERY, resweepable: true }
const sweep = { sipa: SIPA, sipaFactory: FACTORY, deployArgs: cloneArgs, sweepArgs }

const batchOf = (data: Hex) => {
  const decoded = decodeFunctionData({ abi: multicall3Abi, data })
  if (decoded.functionName !== "aggregate3") throw new Error("not an aggregate3 batch")
  return decoded.args[0]
}

describe("buildSipaSweepCall", () => {
  it.each([false, true])(
    "calls deployAndSweep on a factory that has it, whether the address has code (%s) or not",
    (deployed) => {
      const call = buildSipaSweepCall({ ...sweep, deployed, deployAndSweep: true })

      expect(call.to).toBe(FACTORY)
      const decoded = decodeFunctionData({ abi: ISIPAFactoryAbi, data: call.data })
      expect(decoded.functionName).toBe("deployAndSweep")
      expect(decoded.args).toEqual([RECOVERY, true, TOKEN, FEE_JAR, "0x1234", "0x"])
    },
  )

  it("refuses deployAndSweep for an address its factory does not clone", () => {
    const deployArgs = {
      implementation: IMPLEMENTATION,
      intentHash: INTENT_HASH,
      recoveryAddress: FEE_JAR,
      rollupVersion: 7n,
      resweepable: false,
    }
    expect(() =>
      buildSipaSweepCall({ ...sweep, deployArgs, deployed: false, deployAndSweep: true }),
    ).toThrow(/not one of its clones/)
  })

  it("batches the deploy and the sweep of an address without code, and lets neither fail", () => {
    const call = buildSipaSweepCall({ ...sweep, deployed: false, deployAndSweep: false })

    expect(call.to).toBe(MULTICALL3_ADDRESS)
    expect(batchOf(call.data)).toEqual([
      { target: FACTORY, allowFailure: false, callData: encodeDeploySIPA(cloneArgs) },
      { target: SIPA, allowFailure: false, callData: encodeSweep(sweepArgs) },
    ])
  })

  it("batches the sweep alone for an address with code", () => {
    const call = buildSipaSweepCall({ ...sweep, deployed: true, deployAndSweep: false })

    expect(call.to).toBe(MULTICALL3_ADDRESS)
    expect(batchOf(call.data)).toEqual([
      { target: SIPA, allowFailure: false, callData: encodeSweep(sweepArgs) },
    ])
  })

  it.each([
    [
      "the legacy factory",
      {
        implementation: IMPLEMENTATION,
        intentHash: INTENT_HASH,
        recoveryAddress: FEE_JAR,
        rollupVersion: 7n,
        resweepable: false,
      },
      encodeLegacySipaDeploy,
    ],
    [
      "the intent factory",
      {
        implementation: IMPLEMENTATION,
        intentHash: INTENT_HASH,
        recoveryCommitment: RECOVERY,
        rollupVersion: 7n,
        resweepable: true,
        forwardingTable: TABLE,
      },
      encodeIntentDeploySIPA,
    ],
  ] as const)("deploys through %s with that factory's deploy call", (_name, deployArgs, encode) => {
    const call = buildSipaSweepCall({
      ...sweep,
      deployArgs,
      deployed: false,
      deployAndSweep: false,
    })

    expect(batchOf(call.data)[0]).toEqual({
      target: FACTORY,
      allowFailure: false,
      callData: (encode as (args: typeof deployArgs) => Hex)(deployArgs),
    })
  })

  it("batches through the Multicall3 it is given", () => {
    const multicall3: Address = "0x7777777777777777777777777777777777777777"
    const call = buildSipaSweepCall({ ...sweep, deployed: true, deployAndSweep: false, multicall3 })
    expect(call.to).toBe(multicall3)
  })
})
