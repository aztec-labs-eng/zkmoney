// Deployment Test for the Obsidion Deployer FPC contract

import { ObsidionDeployerFPCContractClass } from "../../src/services/ObsidionDeployerFPCContractClass.js"
import { FeeJuiceBridgingService } from "../../src/services/FeeJuiceBridgingService.js"
import { beforeAll, it, describe, expect } from "vitest"
import { setupTest } from "../utils/helper.js"
import { BaseAccount } from "@aztec/aztec.js/account"
import {
  ContractService,
  DEFAULT_CONTRACTS,
  FEE_MULTIPLIER,
  getHardcodedArtifact,
  L1_CHAIN_ID,
  OBSIDION_DEPLOYER_SECRET_KEY,
  ObsidionWalletTest,
  TESTNET_TIMEOUT,
} from "../../src"
import { DeployMethod, SendInteractionOptions } from "@aztec/aztec.js/contracts"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fq, Fr } from "@aztec/aztec.js/fields"
import { ExtendedViemWalletClient } from "@aztec/ethereum/types"
import { FeeJuicePaymentMethodWithClaim } from "@aztec/aztec.js/fee"
import { GasSettings } from "@aztec/stdlib/gas"
import { AccountManager } from "@aztec/aztec.js/wallet"

// goal here is to create the classes we need.

const FEE_JUICE_AMOUNT = 1000000000000000000000n // 1000x less than the amount the wallet has, so we can run the tests multiple times
const MNEMONIC = "test test test test test test test test test test test junk"
const L1_RPC_URL = "http://localhost:8545"

describe("Obsidion Deployer FPC contract deployment", () => {
  let deployerAccount: BaseAccount
  let contractService: ContractService
  let wallet: ObsidionWalletTest
  let l1Client: ExtendedViemWalletClient
  let bridgingService: FeeJuiceBridgingService
  let deployAddress: AztecAddress
  let deployMethod: DeployMethod

  beforeAll(async () => {
    // delpoy everything first, will use sponsored stuff to deploy first.
    const {
      node: _node,
      pxe: _pxe,
      wallet: _wallet,
      accounts: _accounts,
      contractService: _contractService,
      feePaymentMethod: _feePaymentMethod,
      deployOptions: _deployOptions,
    } = await setupTest()

    // create contract service instance
    contractService = ContractService.getInstance()

    deployerAccount = _accounts[0]
    wallet = _wallet
  })

  it(" get the address of the obsidion deployer fpc", async () => {
    const secretKey = Fr.fromHexString(OBSIDION_DEPLOYER_SECRET_KEY)
    const signingKey = Fq.random()

    const accountContract = await ObsidionDeployerFPCContractClass.create(signingKey, wallet.node)

    const accountManager = await AccountManager.create(wallet, secretKey, accountContract)

    const artifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.obsidionDeployerFPC)

    await wallet.registerContract(accountManager.getInstance(), artifact, secretKey)

    const account = await accountManager.getAccount()
    if (!account) {
      throw new Error("Account not found")
    }
    deployAddress = account.getAddress()
    console.log("obsidion deployer fpc account: ", deployAddress.toString())
    expect(account).toBeDefined()
    await wallet.setAccounts([account])

    //check stuff is initialized properly
    deployMethod = await accountManager.getDeployMethod()
    expect(deployMethod).toBeDefined()
  })

  it("good ole bridging from l1", async () => {
    l1Client = FeeJuiceBridgingService.createL1ClientFromMnemonic(
      MNEMONIC,
      0,
      L1_RPC_URL,
      L1_CHAIN_ID.LOCAL,
    )

    bridgingService = FeeJuiceBridgingService.getInstance(
      wallet,
      l1Client,
      L1_RPC_URL,
      L1_CHAIN_ID.LOCAL,
    )

    // check the wallets addresses
    // one of them is the obsidion deployer
    const accounts = await wallet.getAccounts()
    console.log(
      "wallet accounts: ",
      accounts.map((a) => a.item.toString()),
    )
    expect(accounts.length).toBeGreaterThanOrEqual(1)
    expect(accounts.some((a) => a.item.toString() === deployAddress!.toString())).toBe(true)
  })

  it(" bridges the fee juice to the obsidion deployer fpc", async () => {
    const bridge = await bridgingService.bridge(
      FEE_JUICE_AMOUNT,
      deployAddress!,
      true,
      undefined,
      deployerAccount,
    )
    console.log("bridge result: ", bridge)

    //deploy with the claim!!
    const tx = await deployMethod
      .send({
        from: deployAddress,
        fee: {
          paymentMethod: new FeeJuicePaymentMethodWithClaim(deployAddress, {
            claimAmount: bridge.claimAmount,
            claimSecret: bridge.claimSecret,
            messageLeafIndex: bridge.messageLeafIndex,
          }),
          gasSettings: GasSettings.default({
            maxFeesPerGas: (await wallet.node.getCurrentBaseFees()).mul(FEE_MULTIPLIER),
          }),
        },
        skipClassPublication: false,
        skipInstancePublication: false,
      })
      .wait({
        timeout: TESTNET_TIMEOUT,
      })
    expect(tx).toBeDefined()
  })
})
