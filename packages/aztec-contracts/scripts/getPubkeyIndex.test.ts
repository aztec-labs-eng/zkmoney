import { describe, it } from "vitest"
import { ContractService, getObsidionDeployerFPCWallet } from "../src/services/index.js"
import {
  AztecAddress,
  createAztecNodeClient,
  createPXEClient,
  Fq,
  loadContractArtifact,
  NoirCompiledContract,
} from "@aztec/aztec.js"
import { getDeployedTestAccountsWallets } from "@aztec/accounts/testing"
import { sendEmptyTx, WebauthnModuleContract } from "../src/index.js"
import WebAuthnModuleArtifactJson from "../contracts/authenticators/webauthn/target/webauthn_authenticator-WebauthnModule.json"

const PXE_URL = "http://localhost:8080"
// const PXE_URL = "https://pxe.obsidion.xyz"
const pxe = createPXEClient(PXE_URL)

// pnpm test scripts/fetchTokenBalance.test.ts

export async function fetchTokenBalance() {
  const acc = (await getDeployedTestAccountsWallets(pxe))[0]

  const artifact = loadContractArtifact(
    WebAuthnModuleArtifactJson as unknown as NoirCompiledContract,
  )

  const webauthnMod = await WebauthnModuleContract.at(
    AztecAddress.fromString("0x034d28b22413f33f8a9e1410178d392554daaf1e1250df1e5b473ab563d0c83c"),
    artifact,
    acc,
  )

  const selector = (
    await webauthnMod.methods
      .get_current_pubkey_index(
        AztecAddress.fromString(
          "0x29bf09c3b8d601ece1ae9d85e83cb61a5584213fed9f4a95729e644df0d3c8d5",
        ),
      )
      .request()
  ).calls[0].selector
  console.log("selector: ", selector.toString())

  const ret = await webauthnMod.methods
    .get_current_pubkey_index(
      AztecAddress.fromString("0x29bf09c3b8d601ece1ae9d85e83cb61a5584213fed9f4a95729e644df0d3c8d5"),
    )
    .simulate()

  console.log("ret: ", ret)
}

describe("Script", async () => {
  it("script", async () => {
    await fetchTokenBalance()
  })
})
