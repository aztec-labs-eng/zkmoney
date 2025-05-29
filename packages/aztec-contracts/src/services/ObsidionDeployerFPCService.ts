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
import { ContractService } from "../services/ContractService.js"
import { computeArtifactHash } from "@aztec/stdlib/contract"

/**
 * Account contract that authenticates transactions using Schnorr signatures
 * verified against a Grumpkin public key stored in an immutable encrypted note.
 */
export class ObsidionDeployerFPCContractService extends DefaultAccountContract {
  private contractService: ContractService = ContractService.getInstance()

  public async create() {
    try {
      await this.contractService.registerContractWithName("obsidionDeployerFPC")
    } catch (error) {
      console.error("Error registering obsidion deployer fpc contract:", error)
    }
    return this
  }

  constructor(private signingPrivateKey: GrumpkinScalar, private aztecNode: AztecNode) {
    super()

    // try {
    //   if (this.contractService) {
    //     this.contractService.registerContractWithName("obsidionDeployerFPC").catch((error: any) => {
    //       console.error("Error registering obsidion deployer fpc contract:", error)
    //     })
    //   }
    // } catch (error) {
    //   console.error("Error getting ContractService instance:", error)
    // }
  }

  async getDeploymentFunctionAndArgs() {
    const signingPublicKey = await new Schnorr().computePublicKey(this.signingPrivateKey)
    return {
      constructorName: "constructor",
      constructorArgs: [signingPublicKey.x, signingPublicKey.y],
    }
  }

  async getContractArtifact(): Promise<ContractArtifact> {
    if (!this.contractService) {
      throw new Error("ContractService not available")
    }

    return await this.contractService.getArtifactForContract("obsidionDeployerFPC")
  }

  getAuthWitnessProvider(_address: CompleteAddress): AuthWitnessProvider {
    return new SchnorrAuthWitnessProvider(this.signingPrivateKey)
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
  constructor(private signingPrivateKey: GrumpkinScalar) {}

  async createAuthWit(messageHash: Fr): Promise<AuthWitness> {
    const schnorr = new Schnorr()
    const signature = await schnorr.constructSignature(
      messageHash.toBuffer(),
      this.signingPrivateKey,
    )
    return new AuthWitness(messageHash, [...signature.toBuffer()])
  }
}

export async function getObsidionDeployerFPCWallet(
  pxe: PXE,
  aztecNode: AztecNode,
  address?: AztecAddress,
  signingPrivateKey?: GrumpkinScalar,
): Promise<AccountWallet> {
  console.log("getObsidionDeployerFPCWallet")
  if (!address || !signingPrivateKey) {
    const instance = ContractService.getInstance()
    address = address ?? (await instance.getContractAddress("obsidionDeployerFPC"))
    signingPrivateKey =
      signingPrivateKey ??
      GrumpkinScalar.fromString(
        instance.getMyscContractData("obsidionDeployerFPCSigningKey") as string,
      )
    console.log("address: ", address)
    console.log("signingPrivateKey: ", signingPrivateKey)
  }

  if (!address || !signingPrivateKey) {
    throw new Error("Address or signing private key not found")
  }

  const obsidionDeployerService = await new ObsidionDeployerFPCContractService(
    signingPrivateKey,
    aztecNode,
  ).create()

  return getWallet(pxe, address, obsidionDeployerService)
}
