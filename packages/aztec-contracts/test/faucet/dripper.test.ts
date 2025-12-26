import { beforeAll, describe, expect, it } from "vitest"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import { GasSettings } from "@aztec/stdlib/gas"
import { createAztecNode, getSponsoredFeePaymentMethod } from "../utils"
import { AztecNode } from "@aztec/aztec.js/node"
import { ContractArtifact } from "@aztec/stdlib/abi"
import { Contract, SendInteractionOptions } from "@aztec/aztec.js/contracts"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { ObsidionWalletTest, TokenContract } from "../../src"
import { BaseAccount } from "@aztec/aztec.js/account"
import { DripperContract } from "@defi-wonderland/aztec-standards/current/artifacts/Dripper"
import { TokenContractArtifact } from "@defi-wonderland/aztec-standards/current/artifacts/Token"
import { AztecAddress } from "@aztec/stdlib/aztec-address"

//command to start a pxe that is connected to testnet node
// aztec start --port 8081 --pxe --pxe.nodeUrl=https://aztec-alpha-testnet-fullnode.zkv.xyz --l1-chain-id 11155111 --l1-rpc-urls=https://eth-sepolia.public.blastapi.io

//also need to have a local pxe running
// aztec --start sandbox

//THIS JUST TESTS OUR USDC CONTRACT ARTIFACT WILL NEED TO ADD MORE TESTS FOR THE OTHER ONES

describe("Dripper", () => {
  let node: AztecNode
  let aztecWallet: ObsidionWalletTest
  let userAccount: BaseAccount
  let deployerAccount: BaseAccount
  let recipientAccount: BaseAccount
  let tokenContract: TokenContract
  let paymentMethod: SponsoredFeePaymentMethod
  let options: SendInteractionOptions
  let artifact: ContractArtifact
  let tokenDecimals: number
  const SANDBOX_URL = "http://localhost:8080"
  const tokenType = "USDC"
  // Use human-readable amounts
  const mintAmount = "1000"
  const transferAmount = "100"
  const smallTransferAmount = "25"
  const mediumTransferAmount = "50"
  let dripperContract: DripperContract
  let dripperAddress: AztecAddress

  const amount = 100n

  beforeAll(async () => {
    node = await createAztecNode(SANDBOX_URL)
    aztecWallet = await ObsidionWalletTest.create(node)
    const accountData = await getInitialTestAccountsData()
    userAccount = await (
      await aztecWallet.createSchnorrAccount(accountData[0].secret, accountData[0].salt)
    ).getAccount()

    deployerAccount = await (
      await aztecWallet.createSchnorrAccount(accountData[1].secret, accountData[1].salt)
    ).getAccount()

    recipientAccount = await (
      await aztecWallet.createSchnorrAccount(accountData[2].secret, accountData[2].salt)
    ).getAccount()

    paymentMethod = await getSponsoredFeePaymentMethod(aztecWallet.pxe)

    options = {
      from: deployerAccount.getAddress(),
      fee: {
        gasSettings: GasSettings.default({
          maxFeesPerGas: await aztecWallet.node.getCurrentBaseFees(),
        }),
        paymentMethod,
      },
    }
  })

  it("should deploy dripper", async () => {
    const deployed = await DripperContract.deploy(aztecWallet).send(options).deployed()
    dripperContract = deployed
    dripperAddress = deployed.address
    console.log("dripperAddress: ", dripperAddress)
    expect(dripperAddress).toBeDefined()
  })

  it("should deploy a token", async () => {
    const deployed = await Contract.deploy(
      aztecWallet,
      TokenContractArtifact,
      ["Test Token", "TST", 9, dripperAddress, deployerAccount.getAddress()],
      "constructor_with_minter",
    )
      .send(options)
      .deployed()
    tokenContract = deployed as TokenContract
    const tokenAddress = tokenContract.address
    console.log("tokenAddress: ", tokenAddress)
    expect(tokenAddress).toBeDefined()
  })

  it("should drip to public", async () => {
    options.from = recipientAccount.getAddress()

    const dripTx = await dripperContract.methods
      .drip_to_public(tokenContract.address, amount)
      .send({ ...options, from: recipientAccount.getAddress() })
      .wait()
    expect(dripTx.status).toBe("success")

    //get the balance of the recipient
    const balance = await tokenContract.methods
      .balance_of_public(recipientAccount.getAddress())
      .simulate({ from: recipientAccount.getAddress() })
    console.log("balance: ", balance)
    expect(balance).toBe(amount)
  })

  it("should drip to private", async () => {
    const dripTx = await dripperContract.methods
      .drip_to_private(tokenContract.address, amount)
      .send({ ...options, from: recipientAccount.getAddress() })
      .wait()
    expect(dripTx.status).toBe("success")

    //get the balance of the recipient
    const balance = await tokenContract.methods
      .balance_of_private(recipientAccount.getAddress())
      .simulate({ from: recipientAccount.getAddress() })
    console.log("balance: ", balance)
    expect(balance).toBe(amount)
  })
})
