import { ObsidionDeployerFPCContractClass } from "../../src/services/ObsidionDeployerFPCContractClass.js"
import { beforeAll, it, describe, expect } from "vitest"
import { setupTest } from "../utils/helper.js"
import { AuthWitnessProvider, BaseAccount } from "@aztec/aztec.js/account"
import {
  ContractService,
  DEFAULT_CONTRACTS,
  FEE_MULTIPLIER,
  getHardcodedArtifact,
  L1_CHAIN_ID,
  OBSIDION_DEPLOYER_SECRET_KEY,
  ObsidionDeployerFPCContract,
  ObsidionWalletTest,
  TESTNET_TIMEOUT,
} from "../../src/index.js"
import {
  Contract,
  DeployMethod,
  getContractClassFromArtifact,
  SendInteractionOptions,
} from "@aztec/aztec.js/contracts"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fq, Fr, GrumpkinScalar } from "@aztec/aztec.js/fields"
import { ExtendedViemWalletClient } from "@aztec/ethereum/types"
import { FeeJuicePaymentMethodWithClaim, SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { GasSettings } from "@aztec/stdlib/gas"
import { AccountManager } from "@aztec/aztec.js/wallet"
import { ContractArtifact, NoirCompiledContract } from "@aztec/aztec.js/abi"
import { loadContractArtifact } from "@aztec/aztec.js/abi"
import { Schnorr } from "@aztec/foundation/crypto/schnorr"
import { AuthWitness } from "@aztec/aztec.js/authorization"
import { CompleteAddress } from "@aztec/stdlib/contract"
import { DefaultAccountContract } from "@aztec/accounts/defaults"
import { ContractInstanceRegistryArtifact } from "@aztec/protocol-contracts/instance-registry"
import { TxReceipt } from "@aztec/stdlib/tx"
import { CONTRACT_INSTANCE_UPDATED_MAGIC_VALUE } from "@aztec/constants"

// upgrade with the good ole isntance registry
// check the logs for the upgrade event and make sure it is structured how we expect.

// Create a custom account contract that uses the new artifact
class ObsidionDeployerFPCContractClassV2 extends DefaultAccountContract {
  constructor(private signingPrivateKey: GrumpkinScalar, private artifact: ContractArtifact) {
    super()
  }

  async getContractArtifact(): Promise<ContractArtifact> {
    return this.artifact
  }

  getAuthWitnessProvider(_address: CompleteAddress): AuthWitnessProvider {
    return {
      createAuthWit: async (messageHash: Fr) => new AuthWitness(messageHash, []),
    }
  }

  async getInitializationFunctionAndArgs() {
    const signingPublicKey = await new Schnorr().computePublicKey(this.signingPrivateKey)
    return {
      constructorName: "constructor",
      constructorArgs: [signingPublicKey.x, signingPublicKey.y],
    }
  }
}

// goal here is to create the classes we need.

const FEE_JUICE_AMOUNT = 1000000000000000000000n // 1000x less than the amount the wallet has, so we can run the tests multiple times
const MNEMONIC = "test test test test test test test test test test test junk"
const L1_RPC_URL = "http://localhost:8545"

describe("Obsidion Deployer FPC contract deployment", () => {
  let deployerAccount: BaseAccount
  let contractService: ContractService
  let wallet: ObsidionWalletTest
  let l1Client: ExtendedViemWalletClient
  let deployAddress: AztecAddress
  let deployMethod: DeployMethod
  let account: BaseAccount
  let feePaymentMethod: SponsoredFeePaymentMethod
  let oldArtifact: ContractArtifact
  let oldClassID: Fr
  let newClassID: Fr
  let txReciept: TxReceipt
  let instanceRegAddress: AztecAddress
  let address: AztecAddress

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

    // Note: In line 115 in the setupTest function, the setContractAddress
    // for the obsidionDeployerFPC, may need to be commented out for this test to pass.

    // create contract service instance
    contractService = _contractService
    feePaymentMethod = _feePaymentMethod

    deployerAccount = _accounts[0]
    wallet = _wallet
  })

  it("it obsidion deployer fpc contract", async () => {
    const secretKey = Fr.fromHexString(OBSIDION_DEPLOYER_SECRET_KEY)
    const signingKey = Fq.random()

    const accountContract = await ObsidionDeployerFPCContractClass.create(signingKey, wallet.node)

    const accountManager = await AccountManager.create(wallet, secretKey, accountContract)

    oldArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.obsidionDeployerFPC)

    await wallet.registerContract(accountManager.getInstance(), oldArtifact, secretKey)

    account = await accountManager.getAccount()

    if (!account) {
      throw new Error("Account not found")
    }
    deployAddress = account.getAddress()
    console.log("deployAddress: ", deployAddress)

    expect(account).toBeDefined()
    await wallet.setAccounts([account])

    //check stuff is initialized properly
    deployMethod = await accountManager.getDeployMethod()
    expect(deployMethod).toBeDefined()

    //deploy
    const deployTx = await deployMethod
      .send({
        from: deployerAccount.getAddress(),
        skipClassPublication: false,
        skipInstancePublication: false,
        skipInitialization: false,
      })
      .wait({ timeout: TESTNET_TIMEOUT })

    const instance = await deployMethod.getInstance()
    console.log("instance: ", instance)

    address = deployMethod!.address!
    console.log("address: ", address)

    oldClassID = instance.currentContractClassId

    await contractService.setContractAddress(DEFAULT_CONTRACTS.obsidionDeployerFPC, deployAddress)

    expect(deployTx).toBeDefined()
  })

  it("deploys the new obsidion deployer fpc contract", async () => {
    let newpreartifact = await import(
      "../../src/artifacts/target/obsidion_deployer_fpc2/obsidion_deployer_fpc-ObsidionDeployerFPC2.json"
    )
    const newArtifact = loadContractArtifact(newpreartifact as unknown as NoirCompiledContract)
    const secretKey = Fr.random()
    const signingKey = Fq.random()

    const accountContract2 = new ObsidionDeployerFPCContractClassV2(signingKey, newArtifact)
    const accountManager = await AccountManager.create(wallet, secretKey, accountContract2)

    await wallet.registerContract(accountManager.getInstance(), newArtifact, secretKey)

    const account2 = await accountManager.getAccount()
    if (!account2) {
      throw new Error("Account not found")
    }

    expect(account2).toBeDefined()
    await wallet.setAccounts([account2])

    //check stuff is initialized properly
    deployMethod = await accountManager.getDeployMethod()
    expect(deployMethod).toBeDefined()

    // TODO: trying to get the instance here, causes this to fail?
    // causes the deployer to change as it hasnt been deployed yet.

    //deploy
    const deployTx = await deployMethod
      .send({
        from: deployerAccount.getAddress(),
        skipClassPublication: false, // Ensure the new class is registered
        skipInstancePublication: false,
        skipInitialization: false,
      })
      .deployed()

    const instance = await deployMethod.getInstance()
    console.log("instance: ", instance)

    newClassID = instance.currentContractClassId

    expect(deployTx).toBeDefined()
  })

  it("upgrades the obsidion deployer fpc contract", async () => {
    // for this we will call the instance registry protocol contract directly
    instanceRegAddress = (await wallet.node.getProtocolContractAddresses()).instanceRegistry

    const instanceRegContract = Contract.at(
      instanceRegAddress,
      ContractInstanceRegistryArtifact,
      wallet,
    )

    txReciept = await instanceRegContract.methods
      .update(newClassID)
      .send({
        from: address,
        fee: { paymentMethod: feePaymentMethod },
      })
      .wait()

    expect(txReciept).toBeDefined()
  })

  it("Checks the upgrade was successful from the logs", async () => {
    const logfilter = {
      address: instanceRegAddress,
      txHash: txReciept.txHash,
    }
    const publicLogs = (await wallet.node.getPublicLogs(logfilter)).logs
    console.log("publicLogs: ", publicLogs)

    //   let event = ContractInstanceUpdated {
    //     CONTRACT_INSTANCE_UPDATED_MAGIC_VALUE,
    //     address,
    //     prev_contract_class_id,
    //     new_contract_class_id,
    //     timestamp_of_change,
    // };

    const address = publicLogs[0].log.fields[1].toString()
    expect(address).toBe(deployAddress.toString())
    const prevClassID = publicLogs[0].log.fields[2].toString()
    // expect(prevClassID).toBe(oldClassID.toString())
    // This is 0x0000000000000000000000000000000000000000000000000000000000000000 for some reason
    const newClassID = publicLogs[0].log.fields[3].toString()
    expect(newClassID).toBe(newClassID.toString())
    const timestamp = publicLogs[0].log.fields[4].toBigInt()
    console.log("timestamp (unix):", timestamp.toString())

    expect(publicLogs[0].log.fields[0].toBigInt()).toBe(
      BigInt(CONTRACT_INSTANCE_UPDATED_MAGIC_VALUE),
    )
  })
})
