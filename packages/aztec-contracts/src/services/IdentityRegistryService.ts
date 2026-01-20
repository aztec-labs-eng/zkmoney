import { isValidBool, IdentityTransactionResult, simulatePublicCall } from "../utils/index.js"
import { IdentityRegistryContract } from "../artifacts/IdentityRegistry.js"
import { DEFAULT_CONTRACTS } from "./index.js"
import { ServiceBase } from "./ServiceBase.js"
import { ObsidionAccount } from "../obsidion/ObsidionAccount.js"
import { BaseAccount } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { SendInteractionOptions } from "@aztec/aztec.js/contracts"
import { Fr } from "@aztec/aztec.js/fields"

export interface ContractProofData {
  vkeys: {
    vkey_a: bigint[]
    vkey_b: bigint[]
    vkey_c: bigint[]
    vkey_d: bigint[]
  }
  proofs: {
    proof_a: bigint[]
    proof_b: bigint[]
    proof_c: bigint[]
    proof_d: bigint[]
  }
  vkey_hashes: {
    vkey_hash_a: bigint
    vkey_hash_b: bigint
    vkey_hash_c: bigint
    vkey_hash_d: bigint
  }
  public_inputs: {
    input_a: bigint[]
    input_b: bigint[]
    input_c: bigint[]
    input_d: bigint[]
  }
}

export class IdentityRegistryService extends ServiceBase {
  private admin: BaseAccount | undefined

  constructor(wallet: ObsidionWallet, admin?: BaseAccount, identityRegistryAddress?: AztecAddress) {
    super(DEFAULT_CONTRACTS.identityRegistry, wallet, identityRegistryAddress)
    this.admin = admin
  }

  public async getIdentityRegistryContract(): Promise<IdentityRegistryContract> {
    return (await this.getContract()) as IdentityRegistryContract
  }

  public async deployIdentityRegistry(): Promise<IdentityRegistryContract> {
    if (!this.admin) {
      throw new Error("Deployer not found")
    }
    const deployed = await this.deployContract(this.admin, [this.admin.getAddress()])
    return deployed as IdentityRegistryContract
  }

  public async checkOtherUserZkID(address: AztecAddress): Promise<boolean> {
    const identityRegistry = await this.getIdentityRegistryContract()
    const args = [address.toField()]
    const valid = await this.simulateIsValidAddress(args, identityRegistry.address)
    return valid
  }

  public async checkExistingzkID(account: ObsidionAccount): Promise<boolean> {
    const identityRegistry = await this.getIdentityRegistryContract()
    try {
      const args = [account.getAddress().toField()]
      const valid = await this.simulateIsValidAddress(args, identityRegistry.address)
      return valid
    } catch (error) {
      console.error("Error checking if zkID is valid:", error)
      throw error
    }
  }

  public async add_zkID(
    account: ObsidionAccount | BaseAccount,
    contractProofData: {
      vkey: bigint[]
      vkey_hash: bigint
      proof: bigint[]
      public_inputs: bigint[]
    },
    zk_id: bigint,
    options?: SendInteractionOptions,
  ): Promise<IdentityTransactionResult> {
    this.emitInit()
    const identityRegistry = await this.getIdentityRegistryContract()

    console.log("Adding user to identity registry...")
    console.log("contractProofData: ", contractProofData)

    const newContractProofData = {
      vkey: contractProofData.vkey,
      vkey_hash: contractProofData.vkey_hash,
      proof: contractProofData.proof,
      public_inputs: contractProofData.public_inputs,
    }

    const sendOptions: SendInteractionOptions =
      options ?? (await this.wallet.getDefaultSendOptions(account.getAddress()))
    if (account instanceof ObsidionAccount) {
      sendOptions.from = account.getAddress()
    }

    const initFn = async () => {
      const tx = identityRegistry.methods
        .verify_zkID(newContractProofData, zk_id, true, false)
        .send(sendOptions)
      return { tx }
    }

    const buildResult = ({ txHash }: Record<string, unknown>) => {
      console.log("success adding")
      return { txHash: txHash as string }
    }

    return this.sendAndWait(initFn, buildResult)
  }

  public async remove_zkID_with_proof(
    account: ObsidionAccount | BaseAccount,
    contractProofData: {
      vkey: bigint[]
      vkey_hash: bigint
      proof: bigint[]
      public_inputs: bigint[]
    },
    zk_id: bigint,
    options?: SendInteractionOptions,
  ): Promise<IdentityTransactionResult> {
    this.emitInit()
    const identityRegistry = await this.getIdentityRegistryContract()

    console.log("Removing user from identity registry...")

    const sendOptions: SendInteractionOptions =
      options ?? (await this.wallet.getDefaultSendOptions(account.getAddress()))
    if (account instanceof ObsidionAccount) {
      sendOptions.from = account.getAddress()
    }

    const newContractProofData = {
      vkey: contractProofData.vkey,
      vkey_hash: contractProofData.vkey_hash,
      proof: contractProofData.proof,
      public_inputs: contractProofData.public_inputs,
    }

    const initFn = async () => {
      const tx = identityRegistry.methods
        .verify_zkID(newContractProofData, zk_id, false, true)
        .send(sendOptions)
      return { tx }
    }

    const buildResult = ({ txHash }: Record<string, unknown>) => ({ txHash: txHash as string })

    return this.sendAndWait(initFn, buildResult)
  }

  public async remove_zkID_with_address(
    account: ObsidionAccount | BaseAccount,
    options?: SendInteractionOptions,
  ): Promise<IdentityTransactionResult> {
    this.emitInit()
    const identityRegistry = await this.getIdentityRegistryContract()

    console.log("Removing user from identity registry...")

    const sendOptions: SendInteractionOptions =
      options ?? (await this.wallet.getDefaultSendOptions(account.getAddress()))

    const initFn = async () => {
      const tx = identityRegistry.methods.remove_zkID_with_address().send(sendOptions)
      return { tx }
    }

    const buildResult = ({ txHash }: Record<string, unknown>) => ({ txHash: txHash as string })

    return this.sendAndWait(initFn, buildResult)
  }

  public async is_valid_zkID(zk_id: bigint): Promise<boolean> {
    const identityRegistry = await this.getIdentityRegistryContract()
    try {
      const args = [Fr.fromString(zk_id.toString())]
      const isValid = await this.simulatePublicIsValidZkID(args, identityRegistry.address)
      console.log("isValid: ", isValid)
      return isValid
    } catch (error) {
      console.error("Error checking if zkID is valid:", error)
      throw error
    }
  }

  public async get_address_from_zkID(zk_id: bigint): Promise<AztecAddress> {
    const identityRegistry = await this.getIdentityRegistryContract()

    try {
      const args = [Fr.fromString(zk_id.toString())]
      const response = await this.simulatePublicGetAddressFromZkID(args, identityRegistry.address)
      if (!response) {
        throw new Error("Failed to simulate public get_address_from_zkID")
      }
      const initResponse = response.toString()
      return AztecAddress.fromString(initResponse)
    } catch (error) {
      console.error("Error getting address from zkID:", error)
      throw error
    }
  }

  public async get_zkID_from_address(address: AztecAddress): Promise<bigint> {
    const identityRegistry = await this.getIdentityRegistryContract()

    try {
      const args = [address.toField()]
      const response = await this.simulatePublicGetZkIDFromAddress(args, identityRegistry.address)
      if (!response) {
        throw new Error("Failed to simulate public get_zkID_from_address")
      }
      return response[0]?.[0]?.toBigInt() ?? 0n
    } catch (error) {
      console.error("Error getting zkID from address:", error)
      throw error
    }
  }

  private async simulatePublicIsValidZkID(
    args: Fr[],
    contractAddress: AztecAddress,
  ): Promise<boolean> {
    const identityRegistry = await this.getIdentityRegistryContract()
    const functionSignature = "is_valid_zkID(Field)"
    const response = await simulatePublicCall(
      this.wallet,
      identityRegistry.artifact,
      functionSignature,
      contractAddress,
      args,
    )
    if (!response) {
      throw new Error("Failed to simulate public is_valid_zkID")
    }
    const valid = isValidBool(response)
    return valid
  }

  private async simulatePublicGetZkIDFromAddress(
    args: Fr[],
    contractAddress: AztecAddress,
  ): Promise<Fr[][]> {
    const identityRegistry = await this.getIdentityRegistryContract()
    const functionSignature = "get_zkID_from_address((Field))"
    const response = await simulatePublicCall(
      this.wallet,
      identityRegistry.artifact,
      functionSignature,
      contractAddress,
      args,
    )
    if (!response) {
      throw new Error("Failed to simulate public get_zkID_from_address")
    }
    return response
  }

  private async simulatePublicGetAddressFromZkID(
    args: Fr[],
    contractAddress: AztecAddress,
  ): Promise<Fr[][]> {
    const identityRegistry = await this.getIdentityRegistryContract()
    const functionSignature = "get_address_from_zkID(Field)"
    const response = await simulatePublicCall(
      this.wallet,
      identityRegistry.artifact,
      functionSignature,
      contractAddress,
      args,
    )
    if (!response) {
      throw new Error("Failed to simulate public get_address_from_zkID")
    }
    console.log("response: ", response)
    return response
  }

  private async simulateIsValidAddress(
    args: Fr[],
    contractAddress: AztecAddress,
  ): Promise<boolean> {
    const identityRegistry = await this.getIdentityRegistryContract()
    const functionSignature = "is_valid_address(Field)"
    const response = await simulatePublicCall(
      this.wallet,
      identityRegistry.artifact,
      functionSignature,
      contractAddress,
      args,
    )
    if (!response) {
      throw new Error("Failed to simulate public is_valid_address")
    }
    const valid = isValidBool(response)
    return valid
  }
}
