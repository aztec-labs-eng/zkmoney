import { AuthWitness } from "@aztec/circuit-types";
import { Schnorr } from "@aztec/circuits.js/barretenberg";
import { Fr, GrumpkinScalar } from "@aztec/foundation/fields";
import { AztecAddress } from "@aztec/circuits.js";
import { padDeploymentArgs, padWitness } from "../utils/padder.js";
import { KernelAuthenticatorInterface } from "./interfaces.js";
import { SIGN_KEY_TYPE } from "src/backend/services/AccountStorage.js";

export class SchnorrAuthenticator implements KernelAuthenticatorInterface {
  constructor(
    private address: AztecAddress,
    private signingPrivateKey: GrumpkinScalar
  ) {}

  getAddress(): AztecAddress {
    return this.address;
  }

  getSigningPrivateKey(): GrumpkinScalar {
    return this.signingPrivateKey;
  }

  getSigningType() {
    return SIGN_KEY_TYPE.SCHNORR;
  }

  getInitParams() {
    const signingPublicKey = new Schnorr().computePublicKey(
      this.signingPrivateKey
    );

    return padDeploymentArgs([signingPublicKey.x, signingPublicKey.y]);
  }

  createAuthWit(messageHash: Fr): Promise<AuthWitness> {
    const signature = new Schnorr().constructSignature(
      messageHash.toBuffer(),
      this.signingPrivateKey
    );

    const witness = padWitness([this.address, ...signature.e, ...signature.s]);
    return Promise.resolve(new AuthWitness(messageHash, witness));
  }
}
