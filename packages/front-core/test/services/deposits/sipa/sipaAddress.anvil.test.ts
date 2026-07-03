// @vitest-environment node
/**
 * Local-Solidity SIPA parity — the load-bearing pin for the ERC-1167 clone
 * derivation. Deploys the vendored `Registry` (+ linked `SIPAFactory`) on an
 * external anvil, then asserts the offline `computeSIPAAddress` equals the
 * Registry's own `predictSIPA` over the Registry's `sipaImplementation()`.
 *
 * Gated on `SIPA_ANVIL_RPC_URL` (e.g. `http://127.0.0.1:8545`) so the default
 * `pnpm test` neither loads the vendored deploy helper nor requires a running
 * anvil; set it (with `anvil` up) to run this pin.
 */

import { describe, expect, it } from "vitest"
import { createPublicClient, createWalletClient, http, type PublicClient } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { Fr } from "@aztec/foundation/curves/bn254"
import { EthAddress } from "@aztec/foundation/eth-address"
import { predictSIPA } from "@obsidion/sdk"
import { computeSIPAAddress } from "../../../../src/core/services/deposits/sipa"

// anvil's first default account (deterministic, pre-funded).
const ANVIL_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as const

const INPUTS = {
  recipientHash: new Fr(0x00bad08cfd16a87a055afdad9a391e990146b5b50fd279d125bc113570d2c724n),
  recoveryAddress: EthAddress.fromString("0xfd9df8ea9d7350063da52e60e7e1b6d78449786a"),
  rollupVersion: 4127419662n,
  depositPool: EthAddress.fromString("0xE3DA16A0419FCa74BDeC9c7B318E51c61ec55AFb"),
  depositFeeStore: EthAddress.fromString("0x6c5e28bf57af042295dd2614958da23c870f3b4c"),
}

const SIPA_IMPLEMENTATION_ABI = [
  {
    type: "function",
    name: "sipaImplementation",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "address" }],
  },
] as const

describe.runIf(!!process.env.SIPA_ANVIL_RPC_URL)("SIPA parity against a locally-deployed Registry", () => {
  it("offline computeSIPAAddress equals the deployed Registry.predictSIPA", async () => {
    const rpc = process.env.SIPA_ANVIL_RPC_URL as string
    const account = privateKeyToAccount(ANVIL_KEY)
    const publicClient = createPublicClient({ chain: foundry, transport: http(rpc) }) as PublicClient
    const walletClient = createWalletClient({ account, chain: foundry, transport: http(rpc) })

    // Dynamic import so the default run never pulls the vendored deploy helper / artifacts.
    const { deployRegistryAndSIPAFactory } = await import(
      "../../../../../../vendor/oxide/yarn-project/l1-contracts/src/deploy/deploy_registry"
    )
    // predictSIPA ignores the verifier; domainOwner is irrelevant to the derivation. Use the deployer for both.
    const { registry } = await deployRegistryAndSIPAFactory(
      walletClient as never,
      publicClient as never,
      account.address,
      account.address,
    )

    const sipaImplementation = await publicClient.readContract({
      address: registry,
      abi: SIPA_IMPLEMENTATION_ABI,
      functionName: "sipaImplementation",
    })

    const recipientHashHex = `0x${INPUTS.recipientHash.toBuffer().toString("hex")}`
    const onChain = await predictSIPA(
      publicClient as never,
      registry as never,
      recipientHashHex as never,
      INPUTS.recoveryAddress.toString() as never,
      INPUTS.rollupVersion,
      INPUTS.depositPool.toString() as never,
      INPUTS.depositFeeStore.toString() as never,
    )

    const offline = computeSIPAAddress({
      registry: EthAddress.fromString(registry),
      sipaImplementation: EthAddress.fromString(sipaImplementation),
      ...INPUTS,
    })
    expect(offline.toString()).toBe(onChain.toLowerCase())
  }, 60_000)
})
