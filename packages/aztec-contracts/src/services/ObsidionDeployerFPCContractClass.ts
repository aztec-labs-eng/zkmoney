import { type AuthWitnessProvider } from "@aztec/aztec.js/account"
import { FunctionCall, type ContractArtifact } from "@aztec/stdlib/abi"
import { GrumpkinScalar, type Fr } from "@aztec/foundation/fields"
import { type AccountWallet, getWallet } from "@aztec/aztec.js/wallet"
import { DefaultAccountContract } from "@aztec/accounts/defaults"
import {
  AuthWitness,
  AztecAddress,
  AztecNode,
  CompleteAddress,
  PXE,
  Schnorr,
} from "@aztec/aztec.js"
import { lazyValue } from "@shield-labs/utils/dist/utils.js"
import { createTxFromPublicCalls } from "../utils/simulatePublic.js"
import { ContractService, DEFAULT_CONTRACTS, MYSC_CONTRACTS_DATA } from "../services/index.js"

/// TODO: From next deployment, we will have constant signing keys as
/// validation in this contract isn't actually needed anymore.

/**
 * Account contract that authenticates transactions using Schnorr signatures
 * verified against a Grumpkin public key stored in an immutable encrypted note.
 */
export class ObsidionDeployerFPCContractClass extends DefaultAccountContract {
  private contractService: ContractService = ContractService.getInstance()
  private artifact: ContractArtifact | null = null

  public static async create(signingPrivateKey: GrumpkinScalar, aztecNode: AztecNode) {
    try {
      const classInstance = new ObsidionDeployerFPCContractClass(signingPrivateKey, aztecNode)
      await classInstance.contractService.registerContractWithName(
        DEFAULT_CONTRACTS.obsidionDeployerFPC,
      )
      // small delay 0.5 secs
      await new Promise((resolve) => setTimeout(resolve, 500))
      return classInstance
    } catch (error) {
      console.error("Error registering obsidion deployer fpc contract:", error)
      throw error
    }
  }

  private constructor(private signingPrivateKey: GrumpkinScalar, private aztecNode: AztecNode) {
    super()
  }

  async getDeploymentFunctionAndArgs() {
    const signingPublicKey = await new Schnorr().computePublicKey(this.signingPrivateKey)
    return {
      constructorName: "constructor",
      constructorArgs: [signingPublicKey.x, signingPublicKey.y],
    }
  }

  async getContractArtifact(): Promise<ContractArtifact> {
    if (this.artifact) {
      return this.artifact
    }
    this.artifact = await this.contractService.getArtifactForContract("obsidionDeployerFPC")
    return this.artifact
  }

  getAuthWitnessProvider(_address: CompleteAddress): AuthWitnessProvider {
    return new SchnorrAuthWitnessProvider()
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

// Cache for the single admin wallet creation promise
let obsidionDeployerFPCWalletCreationPromise: Promise<AccountWallet> | null = null

export async function getObsidionDeployerFPCWallet(
  pxe: PXE,
  aztecNode: AztecNode,
  address?: AztecAddress,
  signingPrivateKey?: GrumpkinScalar,
): Promise<AccountWallet> {
  // If there's already a pending request, return it
  if (obsidionDeployerFPCWalletCreationPromise) {
    return obsidionDeployerFPCWalletCreationPromise
  }

  // Create the wallet creation promise
  obsidionDeployerFPCWalletCreationPromise = _getObsidionDeployerFPCWallet(
    pxe,
    aztecNode,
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
  pxe: PXE,
  aztecNode: AztecNode,
  address?: AztecAddress,
  signingPrivateKey?: GrumpkinScalar,
): Promise<AccountWallet> {
  if (!address || !signingPrivateKey) {
    const instance = ContractService.getInstance()
    address = address ?? (await instance.getContractAddress(DEFAULT_CONTRACTS.obsidionDeployerFPC))
    signingPrivateKey =
      signingPrivateKey ??
      GrumpkinScalar.fromString(
        instance.getMyscContractData(MYSC_CONTRACTS_DATA.obsidionDeployerFPCSigningKey) as string,
      )
  }

  if (!address || !signingPrivateKey) {
    throw new Error("Address or signing private key not found")
  }

  const obsidionDeployerService = await ObsidionDeployerFPCContractClass.create(
    signingPrivateKey,
    aztecNode,
  )

  return getWallet(pxe, address, obsidionDeployerService)
}
