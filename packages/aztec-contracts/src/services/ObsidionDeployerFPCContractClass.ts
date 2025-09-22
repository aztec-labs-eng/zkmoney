import {
  AuthWitness,
  AztecAddress,
  AztecNode,
  CompleteAddress,
  PXE,
  Schnorr,
} from "@aztec/aztec.js"
import { type AuthWitnessProvider } from "@aztec/aztec.js/account"
import { FunctionCall, type ContractArtifact } from "@aztec/stdlib/abi"
import { Fr, GrumpkinScalar } from "@aztec/foundation/fields"
import { AccountWallet } from "@aztec/aztec.js/wallet"
import { DefaultAccountContract } from "@aztec/accounts/defaults"
import { lazyValue } from "@shield-labs/utils/dist/utils.js"
import { createTxFromPublicCalls } from "../utils/simulatePublic.js"
import { ContractService, DEFAULT_CONTRACTS, MYSC_CONTRACTS_DATA } from "../services/index.js"
import { OBSIDION_DEPLOYER_SECRET_KEY } from "../fee/feeJuiceDeployer.js"

/// TODO: From next deployment, we will have constant signing keys as
/// validation in this contract isn't actually needed anymore.

/**
 * Account contract that authenticates transactions using Schnorr signatures
 * verified against a Grumpkin public key stored in an immutable encrypted note.
 */
export class ObsidionDeployerFPCContractClass extends DefaultAccountContract {
  private contractService: ContractService = ContractService.getInstance()
  private contractRegistration: Promise<void> | null = null
  private artifact: ContractArtifact | null = null

  public static async create(signingPrivateKey: GrumpkinScalar, aztecNode: AztecNode) {
    try {
      const classInstance = new ObsidionDeployerFPCContractClass(signingPrivateKey, aztecNode)
      classInstance.contractRegistration = classInstance.contractService.registerContractWithName(
        DEFAULT_CONTRACTS.obsidionDeployerFPC,
      )

      classInstance.contractRegistration.catch((error) => {
        console.error("Error during ObsidionDeployerFPCContractClass initialization:", error)
      })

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
    console.log("ensureContractsRegistered")
    if (this.contractRegistration) {
      await this.contractRegistration
    }
  }

  async getContractArtifact(): Promise<ContractArtifact> {
    console.log("getContractArtifact")
    if (this.artifact) {
      return this.artifact
    }

    await this.ensureContractsRegistered()
    this.artifact = await this.contractService.getArtifactForContract("obsidionDeployerFPC")
    console.log("artifact.name:", this.artifact.name)
    console.log("artifact.functions:", this.artifact.functions)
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
  console.log(`_getObsidionDeployerFPCWallet: ${address}`)
  const contractService = ContractService.getInstance()

  if (!address || !signingPrivateKey) {
    address =
      address ?? (await contractService.getContractAddress(DEFAULT_CONTRACTS.obsidionDeployerFPC))
    signingPrivateKey =
      signingPrivateKey ??
      GrumpkinScalar.fromString(
        contractService.getMyscContractData(
          MYSC_CONTRACTS_DATA.obsidionDeployerFPCSigningKey,
        ) as string,
      )
  }

  if (!address || !signingPrivateKey) {
    throw new Error("Address or signing private key not found")
  }

  console.log(`address: ${address}`)

  const obsidionDeployerService = await ObsidionDeployerFPCContractClass.create(
    signingPrivateKey,
    aztecNode,
  )

  console.log(`obsidionDeployerService: ${obsidionDeployerService}`)

  let completeAddress = (await pxe.getRegisteredAccounts()).find((completeAddress) =>
    completeAddress.address.equals(address),
  )
  if (!completeAddress) {
    const contractInstance = await contractService.getContractInstance(
      DEFAULT_CONTRACTS.obsidionDeployerFPC,
    )
    completeAddress = await CompleteAddress.fromSecretKeyAndInstance(
      Fr.fromString(OBSIDION_DEPLOYER_SECRET_KEY),
      contractInstance,
    )
  }
  const nodeInfo = await pxe.getNodeInfo()
  const entrypoint = obsidionDeployerService.getInterface(completeAddress, nodeInfo)
  return new AccountWallet(pxe, entrypoint)
}
