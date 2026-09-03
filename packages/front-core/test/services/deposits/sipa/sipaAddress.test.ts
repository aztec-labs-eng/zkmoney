// @vitest-environment node
/**
 * Offline SIPA CREATE2 (ERC-1167 clone-with-immutable-args) — two pins:
 *  1. the derivation matches an independent viem reconstruction of the OZ 5.6.1
 *     clone init code (a different code path from the Buffer assembly under test),
 *  2. (LIVE_OXIDE=1) the derivation matches the deployed `Registry.predictSIPA`
 *     on Sepolia, using that Registry's own `depositSIPAImplementation()` and the
 *     deposit intentHash — deployer = the Registry. The local-Solidity equivalent
 *     runs in `sipaAddress.anvil.test.ts`.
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
import { EthAddress } from "@aztec/foundation/eth-address"
import { extractPinnedOxideEnvTuple } from "@obsidion/core/oxide"
import { predictSIPA } from "@obsidion/sdk"
import { computeSIPAAddress } from "../../../../src/core/services/deposits/sipa"

const INPUTS = {
  sipaFactory: EthAddress.fromString("0x0b903b955dbc0c97252f1ce9e43f8c26e8f5635f"),
  implementation: EthAddress.fromString("0x39dd57b9f2b16e5c9e9e35e18b73c8a2a5d1f7c4"),
  intentHash: Buffer.from(
    "2d2b85117fb7b9c18c24f74d964a952070dc83713469c0493c8ac1bcbed0e171",
    "hex",
  ),
  recoveryAddress: EthAddress.fromString("0xfd9df8ea9d7350063da52e60e7e1b6d78449786a"),
  rollupVersion: 4127419662n,
  depositPool: EthAddress.fromString("0x1DDbB070F55c51b970cba7Ae185A1adC8BcC43DF"),
  depositFeeStore: EthAddress.fromString("0x6f94c6c6014199ae899e086ec75b6a2245371ce3"),
  resweepable: false,
}

/** Independent viem reconstruction of the OZ `Clones._cloneCodeWithImmutableArgs` init code. */
function cloneInitCode(implementation: EthAddress, args: Hex): Hex {
  const argsByteLength = (args.length - 2) / 2
  return encodePacked(
    ["bytes1", "uint16", "bytes17", "address", "bytes15", "bytes"],
    [
      "0x61",
      argsByteLength + 0x2d,
      "0x3d81600a3d39f3363d3d373d3d3d363d73",
      implementation.toString() as `0x${string}`,
      "0x5af43d82803e903d91602b57fd5bf3",
      args,
    ],
  )
}

function abiEncodedArgs(inputs: typeof INPUTS): Hex {
  return encodeAbiParameters(
    parseAbiParameters("bytes32, address, uint256, address, address, bool"),
    [
      `0x${inputs.intentHash.toString("hex")}`,
      inputs.recoveryAddress.toString() as `0x${string}`,
      inputs.rollupVersion,
      inputs.depositPool.toString() as `0x${string}`,
      inputs.depositFeeStore.toString() as `0x${string}`,
      inputs.resweepable,
    ],
  )
}

describe("computeSIPAAddress (ERC-1167 clone)", () => {
  it("matches an independent viem CREATE2 over the clone init code (deployer = SIPAFactory, salt = 0)", () => {
    const expected = getContractAddress({
      opcode: "CREATE2",
      from: INPUTS.sipaFactory.toString() as `0x${string}`,
      salt: `0x${"00".repeat(32)}`,
      bytecode: cloneInitCode(INPUTS.implementation, abiEncodedArgs(INPUTS)),
    })
    expect(computeSIPAAddress(INPUTS).toString()).toBe(expected.toLowerCase())
  })

  it("is sensitive to the implementation and every immutable arg", () => {
    const base = computeSIPAAddress(INPUTS).toString()
    expect(
      computeSIPAAddress({
        ...INPUTS,
        implementation: EthAddress.fromString("0x239474855dff1eb58dca3ee877d599e3c6bd0bd2"),
      }).toString(),
    ).not.toBe(base)
    expect(computeSIPAAddress({ ...INPUTS, intentHash: Buffer.alloc(32, 1) }).toString()).not.toBe(
      base,
    )
    expect(computeSIPAAddress({ ...INPUTS, resweepable: true }).toString()).not.toBe(base)
    expect(
      computeSIPAAddress({ ...INPUTS, rollupVersion: INPUTS.rollupVersion + 1n }).toString(),
    ).not.toBe(base)
    expect(
      computeSIPAAddress({
        ...INPUTS,
        sipaFactory: EthAddress.fromString("0x239474855dff1eb58dca3ee877d599e3c6bd0bd2"),
      }).toString(),
    ).not.toBe(base)
  })
})

const LIVE_MANIFEST_URL =
  process.env.OXIDE_MANIFEST_URL ?? "https://d1162cdsa8f9md.cloudfront.net/dev.v4.json"
const LIVE_PORTAL = process.env.OXIDE_PORTAL

const DEPOSIT_SIPA_IMPLEMENTATION_ABI = [
  {
    type: "function",
    name: "depositSIPAImplementation",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "address" }],
  },
] as const

describe.runIf(process.env.LIVE_OXIDE === "1")("live predictSIPA parity", () => {
  it("offline derivation equals the deployed SIPAFactory.predictSIPA", async () => {
    if (!LIVE_PORTAL) throw new Error("LIVE_OXIDE=1 needs OXIDE_PORTAL")
    const manifest = await (await fetch(LIVE_MANIFEST_URL)).json()
    const { tuple } = extractPinnedOxideEnvTuple(manifest, { portal: LIVE_PORTAL })
    if (!tuple.sipaFactory || !tuple.pool || !tuple.depositFeeStore) {
      throw new Error("live dev.json lacks the SIPA surface")
    }
    const client = createPublicClient({
      transport: http(process.env.SEPOLIA_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com"),
    }) as PublicClient

    const implementation = await client.readContract({
      address: tuple.sipaFactory as `0x${string}`,
      abi: DEPOSIT_SIPA_IMPLEMENTATION_ABI,
      functionName: "depositSIPAImplementation",
    })
    const inputs = {
      ...INPUTS,
      sipaFactory: EthAddress.fromString(tuple.sipaFactory),
      implementation: EthAddress.fromString(implementation),
      rollupVersion: BigInt(tuple.rollupVersion),
      depositPool: EthAddress.fromString(tuple.pool),
      depositFeeStore: EthAddress.fromString(tuple.depositFeeStore),
    }
    const onChain = await predictSIPA(
      client as never,
      tuple.sipaFactory as never,
      inputs.implementation.toString() as never,
      `0x${inputs.intentHash.toString("hex")}` as never,
      inputs.recoveryAddress.toString() as never,
      inputs.rollupVersion,
      tuple.pool as never,
      tuple.depositFeeStore as never,
      inputs.resweepable,
    )
    expect(computeSIPAAddress(inputs).toString()).toBe(onChain.toLowerCase())
  }, 60_000)
})
