// @vitest-environment node
/**
 * Local-Solidity SIPA parity — the load-bearing pin for the ERC-1167 clone derivation, now covering
 * the seventh `registration` word (registration-fee.md §SIPA). Reads the deployed new-stack Registry
 * and asserts the offline `computeSIPAAddress` equals the Registry's own `predictSIPA` for BOTH a
 * plain deposit (`registration = 0`) and a registration SIPA (`registration = keccak256(record)`),
 * over the deployed SIPA implementation.
 *
 * Gated on `SIPA_ANVIL_RPC_URL` (e.g. `http://127.0.0.1:8545`) so the default `pnpm test` neither
 * reads L1 nor requires a running anvil. Targets the shared sandbox's registration stack by default
 * (registry / expected impl overridable via `SIPA_REGISTRY_ADDRESS` / `SIPA_EXPECTED_IMPL`).
 */

import { describe, expect, it } from "vitest"
import { createPublicClient, http, type Address, type PublicClient } from "viem"
import { foundry } from "viem/chains"
import { Fr } from "@aztec/foundation/curves/bn254"
import { EthAddress } from "@aztec/foundation/eth-address"
import { predictSIPA } from "@obsidion/sdk"
import { computeSIPAAddress } from "../../../../src/core/services/deposits/sipa"
import {
  encodeRegistrationData,
  registrationCommitment,
} from "../../../../src/oxide/oxideRegistrationData"
import type { RegistrationRecord } from "@obsidion/core/types"

// The shared sandbox's registration stack (see the task brief); override for another deployment.
const REGISTRY = (process.env.SIPA_REGISTRY_ADDRESS ??
  "0x10ec7842a2c21f1c74ba180f4ee63fc0fc3ac8e5") as Address
const EXPECTED_IMPL = (
  process.env.SIPA_EXPECTED_IMPL ?? "0xd4A5496Ee18948e403F0DA62d3538FfcD367a129"
).toLowerCase()

const REGISTRY_ABI = [
  {
    type: "function",
    name: "sipaImplementation",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "address" }],
  },
] as const

const BASE = {
  recipientCommitment: new Fr(0x2d2b85117fb7b9c18c24f74d964a952070dc83713469c0493c8ac1bcbed0e171n),
  recoveryAddress: EthAddress.fromString("0xfd9df8ea9d7350063da52e60e7e1b6d78449786a"),
  rollupVersion: 4127419662n,
  depositPool: EthAddress.fromString("0x1DDbB070F55c51b970cba7Ae185A1adC8BcC43DF"),
  depositFeeStore: EthAddress.fromString("0x6f94c6c6014199ae899e086ec75b6a2245371ce3"),
}

// A representative record, so the nonzero `registration` is a real keccak256(registrationData).
const RECORD: RegistrationRecord = {
  nameHash: `0x${"11".repeat(32)}`,
  owner: "0x00000000000000000000000000000000000000a1",
  publicKey: { x: 5n, y: 7n },
  l2Address: `0x${"cd".repeat(32)}`,
  resolver: "0x00000000000000000000000000000000000000e0",
  rollupVersion: BASE.rollupVersion,
  beneficiaryId: 1n,
}

describe.runIf(!!process.env.SIPA_ANVIL_RPC_URL)("SIPA parity against the deployed Registry", () => {
  const rpc = process.env.SIPA_ANVIL_RPC_URL as string
  const publicClient = createPublicClient({ chain: foundry, transport: http(rpc) }) as PublicClient

  const onChain = (impl: Address, resweepable: boolean, registration: `0x${string}`) =>
    predictSIPA(
      publicClient as never,
      REGISTRY as never,
      `0x${BASE.recipientCommitment.toBuffer().toString("hex")}` as never,
      BASE.recoveryAddress.toString() as never,
      BASE.rollupVersion,
      BASE.depositPool.toString() as never,
      BASE.depositFeeStore.toString() as never,
      resweepable,
      registration,
    )

  const offline = (impl: Address, resweepable: boolean, registration?: Buffer) =>
    computeSIPAAddress({
      registry: EthAddress.fromString(REGISTRY),
      sipaImplementation: EthAddress.fromString(impl),
      ...BASE,
      resweepable,
      registration,
    })

  it("uses the expected deployed SIPA implementation", async () => {
    const impl = (await publicClient.readContract({
      address: REGISTRY,
      abi: REGISTRY_ABI,
      functionName: "sipaImplementation",
    })) as Address
    expect(impl.toLowerCase()).toBe(EXPECTED_IMPL)
  })

  it("offline == on-chain predictSIPA for a plain deposit (registration = 0)", async () => {
    const impl = (await publicClient.readContract({
      address: REGISTRY,
      abi: REGISTRY_ABI,
      functionName: "sipaImplementation",
    })) as Address
    const zero = `0x${"00".repeat(32)}` as const
    expect(offline(impl, true).toString()).toBe((await onChain(impl, true, zero)).toLowerCase())
  })

  it("offline == on-chain predictSIPA for a registration SIPA (registration = keccak256(record))", async () => {
    const impl = (await publicClient.readContract({
      address: REGISTRY,
      abi: REGISTRY_ABI,
      functionName: "sipaImplementation",
    })) as Address
    const registration = registrationCommitment(RECORD)
    // Sanity: the commitment is keccak256 of the encoded record.
    expect(registration).toHaveLength(66)
    expect(encodeRegistrationData(RECORD)).toHaveLength(2 + 512)
    // A registration SIPA is one-shot (resweepable = false).
    expect(offline(impl, false, Buffer.from(registration.slice(2), "hex")).toString()).toBe(
      (await onChain(impl, false, registration)).toLowerCase(),
    )
  }, 30_000)
})
