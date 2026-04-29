import { describe, it } from "vitest"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { getContractInstanceFromInstantiationParams } from "@aztec/stdlib/contract"
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import { L1_CHAIN_ID } from "@obsidion/core/constants"

// pnpm test scripts/computeBridgeAddress.test.ts

describe("computeBridgeAddress", () => {
  it("compute deterministic bridge address", async () => {
    // Load the token bridge artifact
    const artifactJson = await import(
      "../src/artifacts/target/token_bridge/obsidion_token_bridge-ObsidionTokenBridge.json"
    )
    const artifact = loadContractArtifact(artifactJson as unknown as NoirCompiledContract)

    // Get first test account address (this is the admin address used in tests)
    const accountsData = await getInitialTestAccountsData()
    const adminAddress = accountsData[0].address
    console.log("Admin address:", adminAddress.toString())

    // Constructor args: admin, token, portal, l1_chain_id
    // Using ZERO for token and portal (set later), and L1_CHAIN_ID.LOCAL for local
    const constructorArgs = [
      adminAddress,                         // admin
      AztecAddress.ZERO,                    // token (set later via set_token)
      EthAddress.ZERO,                      // portal (set later)
      new Fr(BigInt(L1_CHAIN_ID.LOCAL)),    // l1_chain_id
    ]

    const instance = await getContractInstanceFromInstantiationParams(artifact, {
      constructorArgs,
      salt: new Fr(0n),
      deployer: AztecAddress.ZERO, // universalDeploy
    })

    console.log("Deterministic bridge address:", instance.address.toString())
    console.log("Bridge address as field:", instance.address.toField().toString())
    console.log("Bridge address hex:", `0x${instance.address.toField().toBigInt().toString(16).padStart(64, '0')}`)
  })
})
