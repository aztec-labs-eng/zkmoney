// @vitest-environment node
/**
 * Offline SIPA CREATE2 — three independent pins:
 *  1. the bundled creation-code fixture is byte-identical to the vendored
 *     `SIPABytecode` (fails on any vendor re-pin that recompiles SIPA),
 *  2. the derivation matches viem's independent CREATE2 + abi encoders,
 *  3. (LIVE_OXIDE=1) the derivation matches the deployed
 *     `Registry.predictSIPA` on Sepolia — deployer = the Registry.
 */

import { describe, expect, it } from "vitest"
import {
  createPublicClient,
  encodeAbiParameters,
  getContractAddress,
  http,
  parseAbiParameters,
  type PublicClient,
} from "viem"
import { Fr } from "@aztec/foundation/curves/bn254"
import { EthAddress } from "@aztec/foundation/eth-address"
import { extractOxideEnvTuple } from "@obsidion/core/oxide"
import { predictSIPA } from "@obsidion/sdk"
// The vendored source of the fixture — test-only reach into vendor/oxide;
// front-core itself carries no dependency on it. `src/abis/SIPA.ts` is
// emitted by gen_abis during the l1-bridge prebuild, which front-core's
// `pnpm test` guarantees via its `build:sdk` step (unlike the vendored
// package's tsc `dest/` output, which needs a further build step).
import { SIPABytecode } from "../../../../../../vendor/oxide/yarn-project/l1-contracts/src/abis/SIPA"
import { SIPA_CREATION_CODE, computeSIPAAddress } from "../../../../src/core/services/deposits/sipa"

const INPUTS = {
  registry: EthAddress.fromString("0x86e84e3f8cd4a562087982f10046c3356a96b5bf"),
  recipientHash: new Fr(0x00bad08cfd16a87a055afdad9a391e990146b5b50fd279d125bc113570d2c724n),
  recoveryAddress: EthAddress.fromString("0xfd9df8ea9d7350063da52e60e7e1b6d78449786a"),
  rollupVersion: 4127419662n,
  depositPool: EthAddress.fromString("0xE3DA16A0419FCa74BDeC9c7B318E51c61ec55AFb"),
  depositFeeStore: EthAddress.fromString("0x6c5e28bf57af042295dd2614958da23c870f3b4c"),
}

describe("SIPA_CREATION_CODE fixture", () => {
  it("is byte-identical to the vendored SIPABytecode (refresh on vendor re-pin)", () => {
    expect(SIPA_CREATION_CODE).toBe(SIPABytecode)
  })
})

describe("computeSIPAAddress", () => {
  it("matches viem's independent CREATE2 derivation (deployer = Registry, salt = 0)", () => {
    const constructorArgs = encodeAbiParameters(
      parseAbiParameters("bytes32, address, uint256, address, address"),
      [
        `0x${INPUTS.recipientHash.toBuffer().toString("hex")}`,
        INPUTS.recoveryAddress.toString() as `0x${string}`,
        INPUTS.rollupVersion,
        INPUTS.depositPool.toString() as `0x${string}`,
        INPUTS.depositFeeStore.toString() as `0x${string}`,
      ],
    )
    const expected = getContractAddress({
      opcode: "CREATE2",
      from: INPUTS.registry.toString() as `0x${string}`,
      salt: `0x${"00".repeat(32)}`,
      bytecode: (SIPA_CREATION_CODE + constructorArgs.slice(2)) as `0x${string}`,
    })
    expect(computeSIPAAddress(INPUTS).toString()).toBe(expected.toLowerCase())
  })

  it("is sensitive to every constructor argument", () => {
    const base = computeSIPAAddress(INPUTS).toString()
    expect(computeSIPAAddress({ ...INPUTS, recipientHash: new Fr(1n) }).toString()).not.toBe(base)
    expect(
      computeSIPAAddress({ ...INPUTS, rollupVersion: INPUTS.rollupVersion + 1n }).toString(),
    ).not.toBe(base)
    expect(
      computeSIPAAddress({
        ...INPUTS,
        registry: EthAddress.fromString("0x239474855dff1eb58dca3ee877d599e3c6bd0bd2"),
      }).toString(),
    ).not.toBe(base)
  })
})

describe.runIf(process.env.LIVE_OXIDE === "1")("live predictSIPA parity", () => {
  it("offline derivation equals the deployed Registry.predictSIPA", async () => {
    const manifest = await (await fetch("https://d1162cdsa8f9md.cloudfront.net/dev.json")).json()
    const { tuple } = extractOxideEnvTuple(manifest, "v4")
    if (!tuple.registry || !tuple.pool || !tuple.depositFeeStore) {
      throw new Error("live dev.json lacks the SIPA surface")
    }
    const client = createPublicClient({
      transport: http(process.env.SEPOLIA_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com"),
    }) as PublicClient

    const inputs = {
      ...INPUTS,
      registry: EthAddress.fromString(tuple.registry),
      rollupVersion: BigInt(tuple.rollupVersion),
      depositPool: EthAddress.fromString(tuple.pool),
      depositFeeStore: EthAddress.fromString(tuple.depositFeeStore),
    }
    const onChain = await predictSIPA(
      client as never,
      tuple.registry as never,
      `0x${inputs.recipientHash.toBuffer().toString("hex")}` as never,
      inputs.recoveryAddress.toString() as never,
      inputs.rollupVersion,
      tuple.pool as never,
      tuple.depositFeeStore as never,
    )
    expect(computeSIPAAddress(inputs).toString()).toBe(onChain.toLowerCase())
  }, 60_000)
})
