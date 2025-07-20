// test if non-publicly-deployed sender can be registered in recipient's pxe and send note to recipient.
import { beforeAll, it, describe, expect } from "vitest"
import { PXE, createPXEClient, AccountWalletWithSecretKey, AztecNode } from "@aztec/aztec.js"
import { getInitialTestAccountsWallets } from "@aztec/accounts/testing"
import { SANDBOX_URL } from "../constants.js"
import {
  getSponsoredFeePaymentMethod,
  SponsoredFeePaymentMethod,
} from "../../src/fee/sponsored_feepayment_method.js"
import { createAccount, createAztecNode, createSchnorrAccountWithOpts } from "../helper.js"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"
import { getSponsoredFPCAddress } from "../../src/fee/sponsored_fpc.js"

// aztec start --sandbox
// aztec start --port 8081 --pxe --pxe.nodeUrl=http://host.docker.internal:8080/
// pnpm test test/counterfactual.test.ts

let aztecNode: AztecNode
let pxe1: PXE
let pxe2: PXE

let feePaymentMethod1: SponsoredFeePaymentMethod
let feePaymentMethod2: SponsoredFeePaymentMethod

let deployer: AccountWalletWithSecretKey

let sender: AccountWalletWithSecretKey
let recipient: AccountWalletWithSecretKey

const MONEY = 1000

beforeAll(async () => {
  pxe1 = createPXEClient(SANDBOX_URL)
  pxe2 = createPXEClient("http://localhost:8081")
  aztecNode = await createAztecNode(SANDBOX_URL)

  deployer = (await getInitialTestAccountsWallets(pxe1))[0]
  console.log("deployer address: ", deployer.getAddress().toString())

  feePaymentMethod1 = await getSponsoredFeePaymentMethod(pxe1)

  const sponsoredFPCContractInstnace = await aztecNode.getContract(await getSponsoredFPCAddress())

  if (!sponsoredFPCContractInstnace) {
    throw new Error("Failed to get contract instance")
  }

  await pxe2.registerContract({
    instance: sponsoredFPCContractInstnace,
    artifact: SponsoredFPCContractArtifact,
  })

  feePaymentMethod2 = await getSponsoredFeePaymentMethod(pxe2)
})

describe("E2E counterfactual setup", () => {
  it("should successfully registerSender", async () => {
    console.log("deploying sender...")
    sender = await (
      await createSchnorrAccountWithOpts(pxe1, {
        skipPublicDeployment: true,
        deployWallet: deployer,
      })
    ).wallet

    console.log("sender: ", sender.getAddress().toString())

    const senderContractMetadata = await pxe1.getContractMetadata(sender.getAddress())
    console.log("senderContractMetadata: ", senderContractMetadata)
    expect(senderContractMetadata.isContractPubliclyDeployed).toBe(false)

    recipient = (await createAccount(pxe2)).wallet

    console.log("recipient: ", recipient.getAddress().toString())

    await pxe2.registerSender(sender.getAddress())

    const registeredAccounts = await pxe2.getSenders()
    console.log(
      "registeredAccounts: ",
      registeredAccounts.map((account) => account.toString()),
    )
    const senderAddress = registeredAccounts
      .find((account) => account.toString() === sender.getAddress().toString())
      ?.toString()
    console.log("found senderAddress: ", senderAddress)

    expect(senderAddress).toBe(sender.getAddress().toString())
  })

  // TODO: Test calling non-init-check methods without initializing contract.
})
