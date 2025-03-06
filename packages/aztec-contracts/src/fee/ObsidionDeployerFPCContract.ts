import { type AuthWitnessProvider } from "@aztec/aztec.js/account"
import { AuthWitness, PXE, type CompleteAddress, type GrumpkinScalar } from "@aztec/circuit-types"
import { Schnorr } from "@aztec/circuits.js/barretenberg"
import { type ContractArtifact } from "@aztec/foundation/abi"
import { type Fr } from "@aztec/foundation/fields"

import { type AccountWallet, getWallet } from "@aztec/aztec.js/wallet"
import { ObsidionDeployerFPCContractArtifact } from "../artifacts/ObsidionDeployerFPC.js"
import { DefaultAccountContract } from "@aztec/accounts/defaults"
import { AztecAddress } from "@aztec/aztec.js"

/**
 * Account contract that authenticates transactions using Schnorr signatures
 * verified against a Grumpkin public key stored in an immutable encrypted note.
 */
export class ObsidionDeployerFPCContractClass extends DefaultAccountContract {
  constructor(private signingPrivateKey: GrumpkinScalar) {
    super(ObsidionDeployerFPCContractArtifact as ContractArtifact)
  }

  async getDeploymentArgs() {
    const signingPublicKey = await new Schnorr().computePublicKey(this.signingPrivateKey)
    return [signingPublicKey.x, signingPublicKey.y]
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
  return getWallet(pxe, address, new ObsidionDeployerFPCContractClass(signingPrivateKey))
}
