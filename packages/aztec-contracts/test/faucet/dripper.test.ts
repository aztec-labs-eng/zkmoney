import { beforeAll, describe, expect, it } from "vitest"
import { ObsidionAccountWalletWithKey } from "../../src/obsidion/ObsidionAccountWalletWithKey"
import {
  AccountWallet,
  AccountWalletWithSecretKey,
  AztecAddress,
  AztecNode,
  Contract,
  ContractArtifact,
  createPXEClient,
  loadContractArtifact,
  NoirCompiledContract,
  PXE,
  readFieldCompressedString,
  SendMethodOptions,
} from "@aztec/aztec.js"
import {
  DripperContract,
  DripperContractArtifact,
} from "@defi-wonderland/aztec-standards/current/artifacts/artifacts/Dripper"
import {
  TokenContract,
  TokenContractArtifact,
} from "@defi-wonderland/aztec-standards/current/artifacts/artifacts/Token"
import {
  getSponsoredFeePaymentMethod,
  SponsoredFeePaymentMethod,
} from "../../src/fee/sponsored_feepayment_method"
import { createAztecNode } from "../helper"
import { getDeployedTestAccountsWallets } from "@aztec/accounts/testing"
import { GasSettings } from "@aztec/stdlib/gas"
import { formatUnits, parseUnits } from "viem"
import { EcdsaK256ModuleContract } from "../../src/artifacts"
import { EcdsaKAuthenticator } from "../../src/obsidion"
import { Fr } from "@aztec/aztec.js"
import { getSponsoredFPCAddress } from "../../src/fee/sponsored_fpc"

//command to start a pxe that is connected to testnet node
// aztec start --port 8081 --pxe --pxe.nodeUrl=https://aztec-alpha-testnet-fullnode.zkv.xyz --l1-chain-id 11155111 --l1-rpc-urls=https://eth-sepolia.public.blastapi.io

//also need to have a local pxe running
// aztec --start sandbox

//THIS JUST TESTS OUR USDC CONTRACT ARTIFACT WILL NEED TO ADD MORE TESTS FOR THE OTHER ONES

describe("Dripper", () => {
  let pxe: PXE
  let node: AztecNode
  let userWallet: AccountWalletWithSecretKey
  let deployerWallet: AccountWalletWithSecretKey
  let recipientWallet: AccountWalletWithSecretKey
  let tokenContract: TokenContract
  let paymentMethod: SponsoredFeePaymentMethod
  let options: SendMethodOptions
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

  const amount = 100n

  beforeAll(async () => {
    pxe = await createPXEClient(SANDBOX_URL)
    node = await createAztecNode(SANDBOX_URL)
    userWallet = (await getDeployedTestAccountsWallets(pxe))[0]
    deployerWallet = (await getDeployedTestAccountsWallets(pxe))[1]
    // Use the third wallet as recipient
    recipientWallet = (await getDeployedTestAccountsWallets(pxe))[2]

    const gasSettings = GasSettings.default({
      maxFeesPerGas: await pxe.getCurrentBaseFees(),
    })
    paymentMethod = await getSponsoredFeePaymentMethod(pxe)

    options = {
      fee: {
        gasSettings,
        paymentMethod,
      },
    }
  })

  it("should deploy dripper", async () => {
    const deployed = await DripperContract.deploy(deployerWallet).send(options).deployed()
    dripperContract = deployed
    const dripperAddress = dripperContract.address
    console.log("dripperAddress: ", dripperAddress)
    expect(dripperAddress).toBeDefined()
  })

  it("should deploy a token", async () => {
    const deployed = await Contract.deploy(
      deployerWallet,
      TokenContractArtifact,
      ["Test Token", "TST", 9, dripperContract.address, deployerWallet.getAddress()],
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
    const dripTx = await dripperContract
      .withWallet(recipientWallet)
      .methods.drip_to_public(tokenContract.address, amount)
      .send(options)
      .wait()
    expect(dripTx.status).toBe("success")

    //get the balance of the recipient
    const balance = await tokenContract.methods
      .balance_of_public(recipientWallet.getAddress())
      .simulate()
    console.log("balance: ", balance)
    expect(balance).toBe(amount)
  })

  it("should drip to private", async () => {
    const dripTx = await dripperContract
      .withWallet(recipientWallet)
      .methods.drip_to_private(tokenContract.address, amount)
      .send(options)
      .wait()
    expect(dripTx.status).toBe("success")

    //get the balance of the recipient
    const balance = await tokenContract.methods
      .balance_of_private(recipientWallet.getAddress())
      .simulate()
    console.log("balance: ", balance)
    expect(balance).toBe(amount)
  })
})
