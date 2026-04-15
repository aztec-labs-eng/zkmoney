import { describe, it } from "vitest"
import { FunctionSelector } from "@aztec/aztec.js/abi"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { computeInnerAuthWitHash } from "@aztec/stdlib/auth-witness"
import { computeVarArgsHash } from "@aztec/stdlib/hash"

// pnpm vitest run scripts/debugInnerHash.test.ts

const DEPOSIT_AMOUNT = 100n * 10n ** 18n
const BRIDGE_ADDRESS = "0x1989f798adf4f946b3d9f2ea5c0533a7955c0324fda8ed57ac4e1223971c6a22"
const PAYLINK_ADDRESS = "0x0a1417f751d003c43eb962ab32df05469a4e80dcf1566bd0f00d554a2e26745f"
const PROTOCOL_INNER_HASH = "0x020a7ca449dfa7e141c17041d83bd93be134dec37709e92a7498bc0e6b169eb6"

describe("debugInnerHash", () => {
  it("try different caller values to match protocol inner_hash", async () => {
    const paylinkAddress = AztecAddress.fromString(PAYLINK_ADDRESS)
    const bridgeAddress = AztecAddress.fromString(BRIDGE_ADDRESS)
    const burnSelector = await FunctionSelector.fromSignature(
      "burn_private((AztecAddress,u128,Field))",
    )

    // The args to burn_private should be [paylinkAddress, amount, 0]
    const args = [paylinkAddress.toField(), new Fr(DEPOSIT_AMOUNT), new Fr(0n)]
    const argsHash = await computeVarArgsHash(args)

    // Try with bridge as caller (what we expect)
    const innerWithBridge = await computeInnerAuthWitHash([
      bridgeAddress.toField(),
      burnSelector.toField(),
      argsHash,
    ])
    console.log("With bridge as caller:", innerWithBridge.toString())
    console.log("Match:", innerWithBridge.toString() === PROTOCOL_INNER_HASH)

    // Try with paylink as caller
    const innerWithPaylink = await computeInnerAuthWitHash([
      paylinkAddress.toField(),
      burnSelector.toField(),
      argsHash,
    ])
    console.log("\nWith paylink as caller:", innerWithPaylink.toString())
    console.log("Match:", innerWithPaylink.toString() === PROTOCOL_INNER_HASH)

    // Try with different selectors
    // Maybe the selector used at runtime is different
    // exit_to_l1_private selector?
    const exitSelector = await FunctionSelector.fromSignature(
      "exit_to_l1_private((AztecAddress,(Field),Field,(Field),u128,Field))",
    )
    console.log("\nexit_to_l1_private selector:", exitSelector.toString())

    // Maybe transfer_private_to_private?
    const transferSelector = await FunctionSelector.fromSignature(
      "transfer_private_to_private((AztecAddress,(AztecAddress),u128,Field))",
    )
    console.log("transfer_private_to_private selector:", transferSelector.toString())

    // Try different argsHash - maybe the nonce isn't 0
    // In the bridge: authwit_nonce comes from exit_to_l1_private parameter
    // The paylink passes 0 as the nonce
    // But what if it's actually a random nonce?

    // Try with nonce = 1
    const argsWithNonce1 = [paylinkAddress.toField(), new Fr(DEPOSIT_AMOUNT), new Fr(1n)]
    const argsHashNonce1 = await computeVarArgsHash(argsWithNonce1)
    const innerNonce1 = await computeInnerAuthWitHash([
      bridgeAddress.toField(),
      burnSelector.toField(),
      argsHashNonce1,
    ])
    console.log("\nWith nonce=1:", innerNonce1.toString())
    console.log("Match:", innerNonce1.toString() === PROTOCOL_INNER_HASH)

    // What if the from address is the admin/deployer account, not the paylink?
    // The deployer account is the one calling claim
    const deployerAddress = AztecAddress.fromString(
      "0x089323ce9a610e9f013b661ce80dde444b554e9f6ed9f5167adb234668f0af72",
    )

    // Try: burn_private(deployerAddress, amount, 0) with bridge as caller
    const argsWithDeployer = [deployerAddress.toField(), new Fr(DEPOSIT_AMOUNT), new Fr(0n)]
    const argsHashDeployer = await computeVarArgsHash(argsWithDeployer)
    const innerWithDeployerArgs = await computeInnerAuthWitHash([
      bridgeAddress.toField(),
      burnSelector.toField(),
      argsHashDeployer,
    ])
    console.log("\nWith deployer as from arg:", innerWithDeployerArgs.toString())
    console.log("Match:", innerWithDeployerArgs.toString() === PROTOCOL_INNER_HASH)

    // Also try: what if msg_sender in burn_private context is the deployer (entrypoint account)?
    const innerWithDeployerCaller = await computeInnerAuthWitHash([
      deployerAddress.toField(),
      burnSelector.toField(),
      argsHash,
    ])
    console.log("\nWith deployer as caller, paylink as from:", innerWithDeployerCaller.toString())
    console.log("Match:", innerWithDeployerCaller.toString() === PROTOCOL_INNER_HASH)

    // Try: admin account as caller
    const adminAddress = AztecAddress.fromString(
      "0x17d49e6e3afc6da6456a7abfeb3fd86a7bce24356d1e3b85c7c89cb0027b4a42",
    )
    const innerWithAdmin = await computeInnerAuthWitHash([
      adminAddress.toField(),
      burnSelector.toField(),
      argsHash,
    ])
    console.log("\nWith admin as caller:", innerWithAdmin.toString())
    console.log("Match:", innerWithAdmin.toString() === PROTOCOL_INNER_HASH)
  })
})
