import { AuthWitness } from "@aztec/stdlib/auth-witness"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { AztecNode } from "@aztec/aztec.js/node"
import { CompleteAddress, ContractInstanceWithAddress } from "@aztec/stdlib/contract"
import { Schnorr } from "@aztec/foundation/crypto/schnorr"
import { BaseAccount } from "@aztec/aztec.js/account"
import { AuthWitnessProvider } from "@aztec/entrypoints/interfaces"
import { FunctionCall, type ContractArtifact } from "@aztec/stdlib/abi"
import { Fr, GrumpkinScalar } from "@aztec/aztec.js/fields"
import { DefaultAccountContract } from "@aztec/accounts/defaults"
import { lazyValue } from "@shield-labs/utils/dist/utils.js"
import { createTxFromPublicCalls } from "../utils/simulatePublic.js"
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { ContractService } from "./contractService/ContractService.js"
import { DEFAULT_CONTRACTS, MYSC_CONTRACTS_DATA } from "./contractService/constants.js"

/// TODO: From next deployment, we will have constant signing keys as
/// validation in this contract isn't actually needed anymore.

// Cache for the single admin wallet creation promise
let obsidionDeployerFPCWalletCreationPromise: Promise<BaseAccount> | null = null
let obsidionDeployerFPCAccount: BaseAccount | null = null

/**
 * Account contract that authenticates transactions using Schnorr signatures
 * verified against a Grumpkin public key stored in an immutable encrypted note.
 */
export class ObsidionDeployerFPCContractClass extends DefaultAccountContract {
  private contractService: ContractService = ContractService.getInstance()
  private contractRegistration: Promise<void> | null = null
  private artifact: ContractArtifact | null = null

  public static async create(
    signingPrivateKey: GrumpkinScalar,
    aztecNode: AztecNode,
    address?: AztecAddress,
  ) {
    try {
      const classInstance = new ObsidionDeployerFPCContractClass(signingPrivateKey, aztecNode)
      // if (address) {
      //   classInstance.contractRegistration =
      //     classInstance.contractService.registerContractWithAddress(address)
      // } else {
      //   classInstance.contractRegistration = classInstance.contractService.registerContractWithName(
      //     DEFAULT_CONTRACTS.obsidionDeployerFPC,
      //   )
      // }

      // classInstance.contractRegistration.catch((error) => {
      //   console.error("Error during ObsidionDeployerFPCContractClass initialization:", error)
      // })

      return classInstance
    } catch (error) {
      console.error("Error registering obsidion deployer fpc contract:", error)
      throw error
    }
  }

  private constructor(private signingPrivateKey: GrumpkinScalar, private aztecNode: AztecNode) {
    super()
  }

  /**
   * Ensures contract registration is complete before proceeding
   */
  private async ensureContractsRegistered(): Promise<void> {
    if (this.contractRegistration) {
      await this.contractRegistration
    }
  }

  async getContractArtifact(): Promise<ContractArtifact> {
    if (this.artifact) {
      return this.artifact
    }

    await this.ensureContractsRegistered()
    this.artifact = await this.contractService.getArtifactForContract("obsidionDeployerFPC")
    return this.artifact
  }

  getAuthWitnessProvider(_address: CompleteAddress): AuthWitnessProvider {
    return new SchnorrAuthWitnessProvider()
  }

  async getInitializationFunctionAndArgs() {
    const signingPublicKey = await new Schnorr().computePublicKey(this.signingPrivateKey)
    return {
      constructorName: "constructor",
      constructorArgs: [signingPublicKey.x, signingPublicKey.y],
    }
  }

  async simulatePublicCalls(calls: FunctionCall[]): Promise<Fr[][]> {
    // avoid unnecessary calls to node
    if (calls.length === 0) {
      return []
    }

    const tx = await createTxFromPublicCalls(await this._nodeInfo(), calls)
    const result = await this.aztecNode.simulatePublicCalls(tx)
    const returnValues = result.publicReturnValues.map((x) => x.values ?? [])
    return returnValues
  }

  private _nodeInfo = lazyValue(async () => {
    const info = await this.aztecNode.getNodeInfo()
    const blockHeader = (await this.aztecNode.getBlockHeader())!
    return { info, blockHeader }
  })
}

/** Creates auth witnesses using Schnorr signatures. */
class SchnorrAuthWitnessProvider implements AuthWitnessProvider {
  constructor() {}

  async createAuthWit(messageHash: Fr): Promise<AuthWitness> {
    return new AuthWitness(messageHash, [])
  }
}

// TODO: below can be ObsiidonDeployerFPCService or smth
// this maybe makes more sense once we wanna put more logic around this contract, .eg. fee-sponsor logic.

export async function getObsidionDeployerFPCWallet(
  wallet: ObsidionWallet,
  address?: AztecAddress,
  signingPrivateKey?: GrumpkinScalar,
): Promise<BaseAccount> {
  if (obsidionDeployerFPCAccount) {
    return obsidionDeployerFPCAccount
  }

  // If there's already a pending request, return it
  if (obsidionDeployerFPCWalletCreationPromise) {
    return obsidionDeployerFPCWalletCreationPromise
  }

  // Create the wallet creation promise
  obsidionDeployerFPCWalletCreationPromise = _getObsidionDeployerFPCWallet(
    wallet,
    address,
    signingPrivateKey,
  )

  // Clean up cache after completion (success or failure)
  obsidionDeployerFPCWalletCreationPromise.finally(() => {
    obsidionDeployerFPCWalletCreationPromise = null
  })

  return obsidionDeployerFPCWalletCreationPromise
}

async function _getObsidionDeployerFPCWallet(
  wallet: ObsidionWallet,
  address?: AztecAddress,
  signingPrivateKey?: GrumpkinScalar,
): Promise<BaseAccount> {
  const secretKey = getSecretKey()
  const contractService = ContractService.getInstance()

  if (!address || !signingPrivateKey) {
    address =
      address ?? (await contractService.getContractAddress(DEFAULT_CONTRACTS.obsidionDeployerFPC))
    signingPrivateKey =
      signingPrivateKey ??
      GrumpkinScalar.fromString(
        (await contractService.getMyscContractData(
          MYSC_CONTRACTS_DATA.obsidionDeployerFPCSigningKey,
        )) as string,
      )
  }

  if (!address || !signingPrivateKey) {
    throw new Error("Address or signing private key not found")
  }

  console.log(
    "ObsidionDeployerFPCContractClass.create: ",
    signingPrivateKey?.toString(),
    address?.toString(),
  )
  const obsidionDeployerService = await ObsidionDeployerFPCContractClass.create(
    signingPrivateKey,
    wallet.node,
    address,
  )

  let completeAddress = (await wallet.pxe.getRegisteredAccounts()).find((ca: CompleteAddress) =>
    ca.address.equals(address),
  )
  if (!completeAddress) {
    let contractInstance: ContractInstanceWithAddress | null = null
    if (address) {
      console.log("getting contract instance with address: ", address.toString())
      contractInstance = await contractService.getContractInstanceWithAddress(address)
    } else {
      console.log("getContractInstance...")
      contractInstance = await contractService.getContractInstance(
        DEFAULT_CONTRACTS.obsidionDeployerFPC,
      )
    }
    completeAddress = await CompleteAddress.fromSecretKeyAndInstance(
      Fr.fromString(secretKey),
      contractInstance,
    )
  }

  console.log(
    "obsidionDeployerFPC completeAddress: ",
    completeAddress.toString().slice(0, 6) + "..." + " " + completeAddress.toString().slice(-6),
  )

  const nodeInfo = await wallet.getChainInfo()
  const accInterface = obsidionDeployerService.getInterface(completeAddress, nodeInfo)

  obsidionDeployerFPCAccount = new BaseAccount(accInterface)
  return obsidionDeployerFPCAccount
}

function getSecretKey(): string {
  const secretKey = process.env.OBSIDION_DEPLOYER_FPC_SECRET_KEY
  // if not found, throw exception
  if (!secretKey) {
    throw new Error("OBSIDION_DEPLOYER_FPC_SECRET_KEY environment variable not set")
  }
  return secretKey
}
