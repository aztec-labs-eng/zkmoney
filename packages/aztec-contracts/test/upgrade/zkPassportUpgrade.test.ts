import { beforeAll, it, describe, expect, assert } from "vitest"
import { setupTest } from "../utils/helper.js"
import { BaseAccount } from "@aztec/aztec.js/account"
import {
  CompressedProofHelper,
  ContractService,
  DEFAULT_CONTRACTS,
  IdentityRegistryContract,
  L1_RPC_URL,
  ObsidionWalletTest,
  sendEmptyTx,
} from "../../src/index.js"
import { getContractClassFromArtifact } from "@aztec/aztec.js/contracts"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { ContractArtifact, NoirCompiledContract } from "@aztec/aztec.js/abi"
import { loadContractArtifact } from "@aztec/aztec.js/abi"
import { getCompressedProofFromFixture } from "../fixtures/zkPassport/zkPassportFixtures.js"
import { EthCheatCodes } from "@aztec/ethereum/test"
import { DateProvider } from "@aztec/foundation/timer"
import { retryUntil } from "@aztec/foundation/retry"
import { AztecNode } from "@aztec/aztec.js/node"
import { L1_RPC_URL as L1_RPC } from "../utils/constants.js"

// Should be able to upgrade by just registering the new instance.

// this is not practical in our test environment
async function warpL2TimeAtLeastBy(
  node: AztecNode,
  duration: bigint | number,
  wallet: ObsidionWalletTest,
  deployerAccount: BaseAccount,
) {
  const currentL2BlockNumber = await node.getBlockNumber()

  // Create eth cheat codes with L1 RPC URL
  const ethCheatCodes = new EthCheatCodes([L1_RPC], new DateProvider())

  // Get current L1 timestamp and calculate target
  const currentTimestamp = await ethCheatCodes.timestamp()
  const targetTimestamp = BigInt(currentTimestamp) + BigInt(duration)

  console.log(`Current L2 block: ${currentL2BlockNumber}`)
  console.log(`Warping L1 time from ${currentTimestamp} to ${targetTimestamp} (+${duration}s)`)

  // Warp L1 timestamp - this advances the L1 chain time
  await ethCheatCodes.warp(targetTimestamp, { resetBlockInterval: true })

  // Wait for a new L2 block to be mined with the updated timestamp
  // The sandbox should automatically produce blocks, so we just wait for the next one
  await retryUntil(
    async () => {
      const newL2BlockNumber = await node.getBlockNumber()
      console.log("newL2BlockNumber", newL2BlockNumber)
      await sendEmptyTx(wallet, deployerAccount)
      if (newL2BlockNumber > currentL2BlockNumber) {
        console.log(`New L2 block mined: ${newL2BlockNumber}`)
        return true
      }
      return false
    },
    "new block after warping L2 time",
    60, // Try for up to 60 seconds
    1, // Check every second
  )
}

const DELAY_TIME = 86399n
const DEFAULT_DELAY = 86400n

describe("Obsidion Deployer FPC contract deployment", () => {
  let deployerAccount: BaseAccount
  let contractService: ContractService
  let wallet: ObsidionWalletTest
  let identityRegistryAddress: AztecAddress
  let feePaymentMethod: SponsoredFeePaymentMethod
  let oldArtifact: ContractArtifact
  let newArtifact: ContractArtifact
  let node: AztecNode
  let oldContract: IdentityRegistryContract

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
    node = _node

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
    oldContract = IdentityRegistryContract.at(identityRegistryAddress, oldArtifact, wallet)
  })

  it("updates the delay", async () => {
    const originalDelay = await oldContract.methods
      .get_update_delay()
      .simulate({ from: deployerAccount.getAddress() })
    expect(originalDelay).toBe(DEFAULT_DELAY) // CORRECT

    const update = await oldContract.methods
      .set_update_delay(DELAY_TIME)
      .send({ from: deployerAccount.getAddress() })
      .wait()
    expect(update).toBeDefined()

    await sendEmptyTx(wallet, deployerAccount)

    // The default is 86400n, we have to wait this amount of time to see the change,
    // in the aztec tests they can have the delay pre set for the expected contract instance.
    // it will only be instantly visible that the change has worked if we increase the delay.

    const update_delay = await oldContract.methods
      .get_update_delay()
      .simulate({ from: deployerAccount.getAddress() })
    console.log("update_delay", update_delay)

    expect(update_delay).toBe(DELAY_TIME)
  })

  it.skip("can we call the old contract. ", async () => {
    const proof = await getCompressedProofFromFixture()
    const formattedProof = await CompressedProofHelper.formatCompressedProofForContract(proof)
    //remove the commitments from the object

    assert(formattedProof !== undefined, "Formatted proof is undefined")

    const formattedProof1 = {
      vkey: formattedProof.vkey,
      vkey_hash: formattedProof.vkey_hash,
      proof: formattedProof.proof,
      public_inputs: formattedProof.public_inputs,
    }
    const passportId = formattedProof1.public_inputs[6]

    const add = await oldContract.methods
      .verify_zkID(formattedProof1, passportId, true, false)
      .send({ from: deployerAccount.getAddress() })
      .wait()
    expect(add).toBeDefined()
  })

  it.skip("deploys the new identity registry contract", async () => {
    let newpreartifact = await import(
      "../../src/artifacts/target/identity_registry2/identity_registry-IdentityRegistry2.json"
    )
    newArtifact = loadContractArtifact(newpreartifact as unknown as NoirCompiledContract)

    const deploy = IdentityRegistryContract.deploy(
      wallet,
      newArtifact,
      deployerAccount.getAddress(),
    )
    const instance = await deploy.getInstance()
    const some = await wallet.registerContract(instance, newArtifact)

    // Needs to be deployed for this to work!!
    // At least one instance of the new contract needs to be deployed so that it is present in the
    // contract_instance_registry

    const tx = await deploy.send({ from: deployerAccount.getAddress() }).deployed()
    const identityRegistryAddress2 = deploy.address!
    expect(identityRegistryAddress2).toBeDefined()
  })

  it.skip("upgrades the identity registry contract", async () => {
    let newpreartifact = await import(
      "../../src/artifacts/target/identity_registry2/identity_registry-IdentityRegistry2.json"
    )
    const newArtifact = loadContractArtifact(newpreartifact as unknown as NoirCompiledContract)

    //get the contract class
    const newContractClass = await getContractClassFromArtifact(newArtifact)

    //upgrade the contract, at
    const upgradeTx = await oldContract.methods
      .upgrade_contract(newContractClass.id)
      .send({ from: deployerAccount.getAddress() })
      .wait()

    expect(upgradeTx).toBeDefined()
  })

  it.skip("advances time by one day", async () => {
    console.log("Warping L2 time by one day...")
    await warpL2TimeAtLeastBy(node, DELAY_TIME, wallet, deployerAccount)
    console.log("Time warped successfully!")

    // Verify a new block was mined
    const currentBlock = await node.getBlockNumber()
    expect(currentBlock).toBeGreaterThan(0)
  })

  it.skip("can call the upgraded contract after delay", async () => {
    // After the delay, the upgrade should have taken effect
    // Now we should be able to call with the new artifact

    const newContract = IdentityRegistryContract.at(identityRegistryAddress, newArtifact, wallet)

    const proof = await getCompressedProofFromFixture()
    const formattedProof = await CompressedProofHelper.formatCompressedProofForContract(proof)

    assert(formattedProof !== undefined, "Formatted proof is undefined")

    const formattedProof1 = {
      vkey: formattedProof.vkey,
      vkey_hash: formattedProof.vkey_hash,
      proof: formattedProof.proof,
      public_inputs: formattedProof.public_inputs,
    }
    const passportId = formattedProof1.public_inputs[6]

    const add = await newContract.methods
      .verify_zkID(formattedProof1, passportId, true, false)
      .send({ from: deployerAccount.getAddress() })
      .wait()
    expect(add).toBeDefined()
  })
})
