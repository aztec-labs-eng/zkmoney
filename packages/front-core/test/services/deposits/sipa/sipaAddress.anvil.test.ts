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
  recipientCommitment: new Fr(0x2d2b85117fb7b9c18c24f74d964a952070dc83713469c0493c8ac1bcbed0e171n),
  recoveryAddress: EthAddress.fromString("0xfd9df8ea9d7350063da52e60e7e1b6d78449786a"),
  rollupVersion: 4127419662n,
  depositPool: EthAddress.fromString("0x1DDbB070F55c51b970cba7Ae185A1adC8BcC43DF"),
  depositFeeStore: EthAddress.fromString("0x6f94c6c6014199ae899e086ec75b6a2245371ce3"),
  resweepable: false,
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

describe.runIf(!!process.env.SIPA_ANVIL_RPC_URL)(
  "SIPA parity against a locally-deployed Registry",
  () => {
    it("offline computeSIPAAddress equals the deployed Registry.predictSIPA", async () => {
      const rpc = process.env.SIPA_ANVIL_RPC_URL as string
      const account = privateKeyToAccount(ANVIL_KEY)
      const publicClient = createPublicClient({
        chain: foundry,
        transport: http(rpc),
      }) as PublicClient
      const walletClient = createWalletClient({ account, chain: foundry, transport: http(rpc) })

      // Dynamic import so the default run never pulls the vendored deploy helper / artifacts.
      const { deployAccountRegistryAndSIPAFactory } = await import(
        "../../../../../../vendor/oxide/yarn-project/l1-contracts/src/deploy/deploy_account_registry"
      )
      // predictSIPA ignores the verifier; domainOwner is irrelevant to the derivation. Use the deployer for both.
      const { accountRegistry: registry } = await deployAccountRegistryAndSIPAFactory(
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

      const recipientCommitmentHex = `0x${INPUTS.recipientCommitment.toBuffer().toString("hex")}`
      const onChain = await predictSIPA(
        publicClient as never,
        registry as never,
        recipientCommitmentHex as never,
        INPUTS.recoveryAddress.toString() as never,
        INPUTS.rollupVersion,
        INPUTS.depositPool.toString() as never,
        INPUTS.depositFeeStore.toString() as never,
        INPUTS.resweepable,
      )

      const offline = computeSIPAAddress({
        registry: EthAddress.fromString(registry),
        sipaImplementation: EthAddress.fromString(sipaImplementation),
        ...INPUTS,
      })
      expect(offline.toString()).toBe(onChain.toLowerCase())
    }, 60_000)
  },
)
