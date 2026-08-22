// @vitest-environment node
/**
 * Offline SIPA CREATE2 (ERC-1167 clone-with-immutable-args) — two pins:
 *  1. the derivation matches an independent viem reconstruction of the OZ 5.6.1
 *     clone init code (a different code path from the Buffer assembly under test),
 *  2. (LIVE_OXIDE=1) the derivation matches the deployed `Registry.predictSIPA`
 *     on Sepolia, using that Registry's own `sipaImplementation()` — deployer =
 *     the Registry. The local-Solidity equivalent runs in `sipaAddress.anvil.test.ts`.
 */

import { describe, expect, it } from "vitest"
import {
  createPublicClient,
  encodeAbiParameters,
  encodePacked,
  getContractAddress,
  http,
  parseAbiParameters,
  type Hex,
  type PublicClient,
} from "viem"
import { Fr } from "@aztec/foundation/curves/bn254"
import { EthAddress } from "@aztec/foundation/eth-address"
import { extractOxideEnvTuple } from "@obsidion/core/oxide"
import { predictSIPA } from "@obsidion/sdk"
import { computeSIPAAddress } from "../../../../src/core/services/deposits/sipa"

const INPUTS = {
  registry: EthAddress.fromString("0x0b903b955dbc0c97252f1ce9e43f8c26e8f5635f"),
  sipaImplementation: EthAddress.fromString("0x39dd57b9f2b16e5c9e9e35e18b73c8a2a5d1f7c4"),
  recipientCommitment: new Fr(0x2d2b85117fb7b9c18c24f74d964a952070dc83713469c0493c8ac1bcbed0e171n),
  recoveryAddress: EthAddress.fromString("0xfd9df8ea9d7350063da52e60e7e1b6d78449786a"),
  rollupVersion: 4127419662n,
  depositPool: EthAddress.fromString("0x1DDbB070F55c51b970cba7Ae185A1adC8BcC43DF"),
  depositFeeStore: EthAddress.fromString("0x6f94c6c6014199ae899e086ec75b6a2245371ce3"),
  resweepable: false,
}

/** Independent viem reconstruction of the OZ `Clones._cloneCodeWithImmutableArgs` init code. */
function cloneInitCode(sipaImplementation: EthAddress, args: Hex): Hex {
  const argsByteLength = (args.length - 2) / 2
  return encodePacked(
    ["bytes1", "uint16", "bytes17", "address", "bytes15", "bytes"],
    [
      "0x61",
      argsByteLength + 0x2d,
      "0x3d81600a3d39f3363d3d373d3d3d363d73",
      sipaImplementation.toString() as `0x${string}`,
      "0x5af43d82803e903d91602b57fd5bf3",
      args,
    ],
  )
}

const ZERO_REGISTRATION = `0x${"00".repeat(32)}` as Hex

function abiEncodedArgs(inputs: typeof INPUTS & { registration?: Buffer }): Hex {
  return encodeAbiParameters(
    parseAbiParameters("bytes32, address, uint256, address, address, bool, bytes32"),
    [
      `0x${inputs.recipientCommitment.toBuffer().toString("hex")}`,
      inputs.recoveryAddress.toString() as `0x${string}`,
      inputs.rollupVersion,
      inputs.depositPool.toString() as `0x${string}`,
      inputs.depositFeeStore.toString() as `0x${string}`,
      inputs.resweepable,
      inputs.registration
        ? (`0x${inputs.registration.toString("hex")}` as Hex)
        : ZERO_REGISTRATION,
    ],
  )
}

describe("computeSIPAAddress (ERC-1167 clone)", () => {
  it("matches an independent viem CREATE2 over the clone init code (deployer = Registry, salt = 0)", () => {
    const expected = getContractAddress({
      opcode: "CREATE2",
      from: INPUTS.registry.toString() as `0x${string}`,
      salt: `0x${"00".repeat(32)}`,
      bytecode: cloneInitCode(INPUTS.sipaImplementation, abiEncodedArgs(INPUTS)),
    })
    expect(computeSIPAAddress(INPUTS).toString()).toBe(expected.toLowerCase())
  })

  it("is sensitive to the implementation and every immutable arg", () => {
    const base = computeSIPAAddress(INPUTS).toString()
    expect(
      computeSIPAAddress({
        ...INPUTS,
        sipaImplementation: EthAddress.fromString("0x239474855dff1eb58dca3ee877d599e3c6bd0bd2"),
      }).toString(),
    ).not.toBe(base)
    expect(computeSIPAAddress({ ...INPUTS, recipientCommitment: new Fr(1n) }).toString()).not.toBe(
      base,
    )
    expect(computeSIPAAddress({ ...INPUTS, resweepable: true }).toString()).not.toBe(base)
    expect(
      computeSIPAAddress({ ...INPUTS, rollupVersion: INPUTS.rollupVersion + 1n }).toString(),
    ).not.toBe(base)
    expect(
      computeSIPAAddress({
        ...INPUTS,
        registry: EthAddress.fromString("0x239474855dff1eb58dca3ee877d599e3c6bd0bd2"),
      }).toString(),
    ).not.toBe(base)
    // The seventh `registration` word: a nonzero commitment is a different SIPA address.
    expect(
      computeSIPAAddress({ ...INPUTS, registration: Buffer.alloc(32, 0xab) }).toString(),
    ).not.toBe(base)
  })

  it("a nonzero registration matches the independent CREATE2 over the 7-word args", () => {
    const registration = Buffer.alloc(32, 0x42)
    const withReg = { ...INPUTS, registration }
    const expected = getContractAddress({
      opcode: "CREATE2",
      from: INPUTS.registry.toString() as `0x${string}`,
      salt: `0x${"00".repeat(32)}`,
      bytecode: cloneInitCode(INPUTS.sipaImplementation, abiEncodedArgs(withReg)),
    })
    expect(computeSIPAAddress(withReg).toString()).toBe(expected.toLowerCase())
  })
})

const SIPA_IMPLEMENTATION_ABI = [
  {
    type: "function",
    name: "sipaImplementation",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "address" }],
  },
] as const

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

    const sipaImplementation = await client.readContract({
      address: tuple.registry as `0x${string}`,
      abi: SIPA_IMPLEMENTATION_ABI,
      functionName: "sipaImplementation",
    })
    const inputs = {
      ...INPUTS,
      registry: EthAddress.fromString(tuple.registry),
      sipaImplementation: EthAddress.fromString(sipaImplementation),
      rollupVersion: BigInt(tuple.rollupVersion),
      depositPool: EthAddress.fromString(tuple.pool),
      depositFeeStore: EthAddress.fromString(tuple.depositFeeStore),
    }
    const onChain = await predictSIPA(
      client as never,
      tuple.registry as never,
      `0x${inputs.recipientCommitment.toBuffer().toString("hex")}` as never,
      inputs.recoveryAddress.toString() as never,
      inputs.rollupVersion,
      tuple.pool as never,
      tuple.depositFeeStore as never,
      inputs.resweepable,
    )
    expect(computeSIPAAddress(inputs).toString()).toBe(onChain.toLowerCase())
  }, 60_000)
})
