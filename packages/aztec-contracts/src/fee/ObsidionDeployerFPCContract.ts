import { type AuthWitnessProvider } from "@aztec/aztec.js/account"
import { type ContractArtifact } from "@aztec/stdlib/abi"
import { GrumpkinScalar, type Fr } from "@aztec/foundation/fields"
import { type AccountWallet, getWallet } from "@aztec/aztec.js/wallet"
import { ObsidionDeployerFPCContractArtifact } from "../artifacts/ObsidionDeployerFPC.js"
import { DefaultAccountContract } from "@aztec/accounts/defaults"
import { AuthWitness, AztecAddress, CompleteAddress, PXE, Schnorr } from "@aztec/aztec.js"
import { Fr as RealFr } from "@aztec/aztec.js"

/**
 * Account contract that authenticates transactions using Schnorr signatures
 * verified against a Grumpkin public key stored in an immutable encrypted note.
 */
export class ObsidionDeployerFPCContractClass extends DefaultAccountContract {
  constructor(private signingPrivateKey: GrumpkinScalar) {
    super()
  }

  async getDeploymentFunctionAndArgs() {
    const signingPublicKey = await new Schnorr().computePublicKey(this.signingPrivateKey)
    return {
      constructorName: "constructor",
      constructorArgs: [signingPublicKey.x, signingPublicKey.y],
    }
  }

  getContractArtifact(): Promise<ContractArtifact> {
    return Promise.resolve(ObsidionDeployerFPCContractArtifact)
  }

  getAuthWitnessProvider(_address: CompleteAddress): AuthWitnessProvider {
    return new SchnorrAuthWitnessProvider(this.signingPrivateKey)
  }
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

export function getObsidionDeployerFPCWallet(
  pxe: PXE,
  address: AztecAddress,
  signingPrivateKey: GrumpkinScalar,
): Promise<AccountWallet> {
  //register the account with PXE
  // const wallet = await getWallet(pxe, address, new ObsidionDeployerFPCContractClass(signingPrivateKey))
  // const partialAddress = await wallet.getCompleteAddress().partialAddress
  // const secretKey = RealFr.fromBuffer(signingPrivateKey.toBuffer())
  // await pxe.registerAccount( secretKey, partialAddress )

  
  return getWallet(pxe, address, new ObsidionDeployerFPCContractClass(signingPrivateKey))
}
