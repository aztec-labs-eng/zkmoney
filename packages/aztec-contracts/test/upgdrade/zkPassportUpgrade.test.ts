import { beforeAll, it, describe, expect } from "vitest"
import { setupTest } from "../utils/helper.js"
import { BaseAccount } from "@aztec/aztec.js/account"
import {
  ContractService,
  DEFAULT_CONTRACTS,
  IdentityRegistryContract,
  ObsidionWalletTest,
} from "../../src"
import { getContractClassFromArtifact } from "@aztec/aztec.js/contracts"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { ContractArtifact, NoirCompiledContract } from "@aztec/aztec.js/abi"
import { loadContractArtifact } from "@aztec/aztec.js/abi"

describe("Obsidion Deployer FPC contract deployment", () => {
  let deployerAccount: BaseAccount
  let contractService: ContractService
  let wallet: ObsidionWalletTest
  let identityRegistryAddress: AztecAddress
  let feePaymentMethod: SponsoredFeePaymentMethod
  let oldArtifact: ContractArtifact
  let newArtifact: ContractArtifact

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
    contractService = _contractService
    feePaymentMethod = _feePaymentMethod

    deployerAccount = _accounts[0]
    wallet = _wallet
  })

  it("it deploys the identity registry contract", async () => {
    oldArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.identityRegistry)

    const deploy = IdentityRegistryContract.deploy(
      wallet,
      oldArtifact,
      deployerAccount.getAddress(),
    )

    const tx = await deploy.send({ from: deployerAccount.getAddress() }).deployed()

    identityRegistryAddress = deploy.address!
    expect(identityRegistryAddress).toBeDefined()
  })

  it("deploys the new identity registry contract", async () => {
    let newpreartifact = await import(
      "../../src/artifacts/target/identity_registry2/identity_registry-IdentityRegistry2.json"
    )
    newArtifact = loadContractArtifact(newpreartifact as unknown as NoirCompiledContract)

    const deploy = IdentityRegistryContract.deploy(
      wallet,
      newArtifact,
      deployerAccount.getAddress(),
    )
    const tx = await deploy.send({ from: deployerAccount.getAddress() }).deployed()
    const identityRegistryAddress2 = deploy.address!
    expect(identityRegistryAddress).toBeDefined()
  })

  it("upgrades the obsidion deployer fpc contract", async () => {
    let newpreartifact = await import(
      "../../src/artifacts/target/identity_registry2/identity_registry-IdentityRegistry2.json"
    )
    const newArtifact = loadContractArtifact(newpreartifact as unknown as NoirCompiledContract)

    //get the contract class
    const newContractClass = await getContractClassFromArtifact(newArtifact)

    const oldContract = IdentityRegistryContract.at(identityRegistryAddress, oldArtifact, wallet)

    //upgrade the contract
    const upgradeTx = await oldContract.methods
      .upgrade_contract(newContractClass.id)
      .send({ from: deployerAccount.getAddress() })
      .wait()

    expect(upgradeTx).toBeDefined()
  })
})
