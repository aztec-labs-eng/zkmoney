// @vitest-environment node
/**
 * Offline SIPA CREATE2 (ERC-1167 clone-with-immutable-args) — the derivation matches an independent
 * viem reconstruction of the OZ 5.6.1 clone init code (a different code path from the Buffer assembly
 * under test), over the intent-shape args: `(intentHash, recoveryAddress, rollupVersion, depositPool,
 * depositFeeStore, resweepable)` cloned over the intent-type `implementation`.
 *
 * On-chain `Registry.predictSIPA` parity (LIVE_OXIDE / the anvil sibling) is deferred to Phase 4,
 * when `predictSIPA` takes the `implementation` + `intentHash`; the LIVE block below only reads a
 * real implementation off a live registry to derive over.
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
import { extractOxideEnvTuple } from "@obsidion/core/oxide"
// Import the derivation directly, not via the `sipa` barrel: the barrel re-exports `stealth`, which
// pulls `@obsidion/sdk` and the vendored oxide-lib crypto chain this pure test does not need.
import { computeSIPAAddress } from "../../../../src/core/services/deposits/sipa/sipaAddress"

const INTENT_HASH = Buffer.from(
  "2d2b85117fb7b9c18c24f74d964a952070dc83713469c0493c8ac1bcbed0e171",
  "hex",
)

const INPUTS = {
  registry: EthAddress.fromString("0x0b903b955dbc0c97252f1ce9e43f8c26e8f5635f"),
  implementation: EthAddress.fromString("0x39dd57b9f2b16e5c9e9e35e18b73c8a2a5d1f7c4"),
  intentHash: INTENT_HASH,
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

/** abi.encode(SIPA.Args) — the six intent-shape words, `intentHash` first. */
function abiEncodedArgs(inputs: typeof INPUTS): Hex {
  return encodeAbiParameters(
    parseAbiParameters("bytes32, address, uint256, address, address, bool"),
    [
      `0x${inputs.intentHash.toString("hex")}` as Hex,
      inputs.recoveryAddress.toString() as `0x${string}`,
      inputs.rollupVersion,
      inputs.depositPool.toString() as `0x${string}`,
      inputs.depositFeeStore.toString() as `0x${string}`,
      inputs.resweepable,
    ],
  )
}

describe("computeSIPAAddress (ERC-1167 clone)", () => {
  it("matches an independent viem CREATE2 over the clone init code (deployer = Registry, salt = 0)", () => {
    const expected = getContractAddress({
      opcode: "CREATE2",
      from: INPUTS.registry.toString() as `0x${string}`,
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
    // A different intentHash is a different intent, so a different SIPA address.
    expect(computeSIPAAddress({ ...INPUTS, intentHash: Buffer.alloc(32, 0xab) }).toString()).not.toBe(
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
  })

  it("rejects an intentHash that is not 32 bytes", () => {
    expect(() => computeSIPAAddress({ ...INPUTS, intentHash: Buffer.alloc(31) })).toThrow(/32 bytes/)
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

describe.runIf(process.env.LIVE_OXIDE === "1")("live registry implementation", () => {
  it("offline derivation matches the viem CREATE2 over the live registry's SIPA implementation", async () => {
    const manifest = await (await fetch("https://d1162cdsa8f9md.cloudfront.net/dev.json")).json()
    const { tuple } = extractOxideEnvTuple(manifest, "v4")
    if (!tuple.registry) {
      throw new Error("live dev.json lacks the SIPA surface")
    }
    const client = createPublicClient({
      transport: http(process.env.SEPOLIA_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com"),
    }) as PublicClient

    const implementation = await client.readContract({
      address: tuple.registry as `0x${string}`,
      abi: SIPA_IMPLEMENTATION_ABI,
      functionName: "sipaImplementation",
    })
    const inputs = {
      ...INPUTS,
      registry: EthAddress.fromString(tuple.registry),
      implementation: EthAddress.fromString(implementation),
    }
    const expected = getContractAddress({
      opcode: "CREATE2",
      from: tuple.registry as `0x${string}`,
      salt: `0x${"00".repeat(32)}`,
      bytecode: cloneInitCode(inputs.implementation, abiEncodedArgs(inputs)),
    })
    expect(computeSIPAAddress(inputs).toString()).toBe(expected.toLowerCase())
  }, 60_000)
})
