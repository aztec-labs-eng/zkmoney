import { IdentityTransactionResult } from "../utils/index.js"
import { IdentityRegistryContract } from "../artifacts/IdentityRegistry.js"
import { DEFAULT_CONTRACTS } from "./index.js"
import { MethodOptions, ServiceContractBase } from "./ServiceBase.js"
import { Account } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { SendInteractionOptions } from "@aztec/aztec.js/contracts"
import { Fr } from "@aztec/aztec.js/fields"

/**
 * ContractProofData describes the data structure required by the Aztec contract's
 * `verify_proof_with_type` function. This includes collections of vkeys, proofs,
 * vkey hashes, and public inputs, currently grouped as a–d. The structure can be
 * extended to support an arbitrary number of subproofs as needed.
 */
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

export class IdentityRegistryService extends ServiceContractBase {
  private admin: Account | undefined

  constructor(wallet: ObsidionWallet, admin?: Account, identityRegistryAddress?: AztecAddress) {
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

  public async addZkID(
    account: Account,
    contractProofData: {
      vkey: bigint[]
      vkey_hash: bigint
      proof: bigint[]
      public_inputs: bigint[]
    },
    zk_id: bigint,
    options?: MethodOptions,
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

    const sendOptions = await this.getSendOptions(account.getAddress(), options)

    const initFn = async () => {
      const interaction = identityRegistry.methods.verify_zkID(
        newContractProofData,
        zk_id,
        true,
        false,
      )
      return { interaction }
    }

    const buildResult = ({ txHash }: Record<string, unknown>) => {
      console.log("success adding")
      return { txHash: txHash as string }
    }

    return this.sendAndWait(initFn, buildResult, {
      sendOptions,
      profile: options?.profile,
    })
  }

  public async removeZkIDWithProof(
    account: Account,
    contractProofData: {
      vkey: bigint[]
      vkey_hash: bigint
      proof: bigint[]
      public_inputs: bigint[]
    },
    zk_id: bigint,
    options?: MethodOptions,
  ): Promise<IdentityTransactionResult> {
    this.emitInit()
    const identityRegistry = await this.getIdentityRegistryContract()

    console.log("Removing user from identity registry...")

    const sendOptions = await this.getSendOptions(account.getAddress(), options)

    const newContractProofData = {
      vkey: contractProofData.vkey,
      vkey_hash: contractProofData.vkey_hash,
      proof: contractProofData.proof,
      public_inputs: contractProofData.public_inputs,
    }

    const initFn = async () => {
      const interaction = identityRegistry.methods.verify_zkID(
        newContractProofData,
        zk_id,
        false,
        true,
      )
      return { interaction }
    }

    const buildResult = ({ txHash }: Record<string, unknown>) => ({ txHash: txHash as string })

    return this.sendAndWait(initFn, buildResult, {
      sendOptions,
      profile: options?.profile,
    })
  }

  public async removeZkIDWithAddress(
    account: Account,
    options?: MethodOptions,
  ): Promise<IdentityTransactionResult> {
    this.emitInit()
    const identityRegistry = await this.getIdentityRegistryContract()

    console.log("Removing user from identity registry...")

    const sendOptions = await this.getSendOptions(account.getAddress(), options)

    const initFn = async () => {
      const interaction = identityRegistry.methods.remove_zkID_with_address()
      return { interaction }
    }

    const buildResult = ({ txHash }: Record<string, unknown>) => ({ txHash: txHash as string })

    return this.sendAndWait(initFn, buildResult, {
      sendOptions,
      profile: options?.profile,
    })
  }

  public async getIsValidZkID(
    zk_id: bigint,
    account: Account,
  ): Promise<boolean> {
    const identityRegistry = await this.getIdentityRegistryContract()
    const zkIdField = Fr.fromString(zk_id.toString())
    try {
      const call = await identityRegistry.methods.is_valid_zkID(zkIdField).getFunctionCall()
      return await this.wallet.simulatePublicCall(call, 'bool')
    } catch (e) {
      console.log("simulatePublicCall failed, falling back to contract instance method: ", e)
      const response = await identityRegistry.methods
        .is_valid_zkID(zkIdField)
        .simulate({ from: account.getAddress() })
      return response !== 0n
    }
  }

  public async getZkIDFromAddress(
    address: AztecAddress,
    account: Account,
  ): Promise<bigint> {
    const identityRegistry = await this.getIdentityRegistryContract()
    try {
      const call = await identityRegistry.methods.get_zkID_from_address(address).getFunctionCall()
      return await this.wallet.simulatePublicCall(call, 'bigint')
    } catch (e) {
      console.log("simulatePublicCall failed, falling back to contract instance method: ", e)
      const response = await identityRegistry.methods
        .get_zkID_from_address(address)
        .simulate({ from: account.getAddress() })
      return BigInt(response.toString())
    }
  }

  public async getAddressFromZkID(
    zk_id: bigint,
    account: Account,
  ): Promise<AztecAddress> {
    const identityRegistry = await this.getIdentityRegistryContract()
    const zkIdField = Fr.fromString(zk_id.toString())
    try {
      const call = await identityRegistry.methods.get_address_from_zkID(zkIdField).getFunctionCall()
      return await this.wallet.simulatePublicCall(call, 'address')
    } catch (e) {
      console.log("simulatePublicCall failed, falling back to contract instance method: ", e)
      const response = await identityRegistry.methods
        .get_address_from_zkID(zkIdField)
        .simulate({ from: account.getAddress() })
      return AztecAddress.fromBigInt(BigInt(response.toString()))
    }
  }

  public async getIsValidAddress(
    address: AztecAddress,
    account: Account,
  ): Promise<boolean> {
    const identityRegistry = await this.getIdentityRegistryContract()
    try {
      const call = await identityRegistry.methods.is_valid_address(address).getFunctionCall()
      return await this.wallet.simulatePublicCall(call, 'bool')
    } catch (e) {
      console.log("simulatePublicCall failed, falling back to contract instance method: ", e)
      const response = await identityRegistry.methods
        .is_valid_address(address)
        .simulate({ from: account.getAddress() })
      return response !== 0n
    }
  }
}
