import { AuthWitness } from "@aztec/circuit-types";
import { Fr } from "@aztec/foundation/fields";
import { AztecAddress } from "@aztec/circuits.js";
import { padDeploymentArgs, padWitness } from "../utils";
import * as viem from "viem";
import * as viemAa from "viem/account-abstraction";
import { assert } from "ts-essentials";
import { SIGN_KEY_TYPE } from "src/backend/services/AccountStorage";
import { KernelAuthenticatorInterface } from "./interfaces";

export class WebauthnAuthenticator implements KernelAuthenticatorInterface {
  constructor(
    private address: AztecAddress,
    private userId: string,
    private credentialId: string,
    private publicKey: Buffer
  ) {}

  getAddress() {
    return this.address;
  }

  getUserId() {
    return this.userId;
  }
  getCredentialId() {
    return this.credentialId;
  }
  getPubkey() {
    return this.publicKey;
  }

  getSigningType() {
    return SIGN_KEY_TYPE.WEB_AUTHN;
  }

  getSigningPrivateKey() {
    return undefined;
  }

  getInitParams() {
    return padDeploymentArgs(this.publicKey);
  }

  async createAuthWit(messageHash: Fr): Promise<AuthWitness> {
    console.log("createAuthWit...");
    console.log("messageHash: ", messageHash.toString());
    const webauthnParams = {
      credential: {
        id: this.credentialId,
        publicKey: viem.stringToHex(this.publicKey.toString("hex")),
      },
    };

    const webauthnAccount = viemAa.toWebAuthnAccount(webauthnParams);
    const sig = await webauthnAccount.sign({ hash: messageHash.toString() });
    const challengeIndex = sig.webauthn.challengeIndex + `"challenge":"`.length;
    console.log("sig", sig);
    console.log("sig.signature", sig.signature);
    console.log("sig.webauthn.clientDataJSON", sig.webauthn.clientDataJSON);
    console.log(
      "sig.webauthn.clientDataJSON.length",
      sig.webauthn.clientDataJSON.length
    );
    console.log(
      "sig.webauthn.authenticatorData",
      sig.webauthn.authenticatorData
    );
    console.log("challengeIndex", challengeIndex);

    const signature = {
      signature: Array.from(viem.toBytes(sig.signature)),
      clientDataJSON: Array.from(
        viem.toBytes(viem.stringToHex(sig.webauthn.clientDataJSON))
      ),
      authenticatorData: Array.from(
        viem.toBytes(sig.webauthn.authenticatorData)
      ),
      challengeIndex,
    };
    const result: Fr[] = [];
    let lenEach = 0;
    for (const value of signature.signature) {
      result.push(new Fr(value));
      lenEach++;
    }
    console.log("sig len: ", lenEach);
    lenEach = 0;

    for (const value of signature.authenticatorData) {
      result.push(new Fr(value));
      lenEach++;
    }
    console.log("authdata len: ", lenEach);
    lenEach = 0;

    for (const value of signature.clientDataJSON) {
      result.push(new Fr(value));
      lenEach++;
    }
    console.log("clientdata len: ", lenEach);
    // result.push(new Fr(signature.challengeIndex));

    console.log("signature in createAuthWit: ", result);
    const witness = padWitness([this.address.toField(), ...result]);
    console.log("padded witness in createAuthWit: ", witness);
    return Promise.resolve(new AuthWitness(messageHash, witness));
  }
}

export function arrayPadEnd<T>(
  array: T[],
  targetLength: number,
  padValue: T
): T[] {
  assert(array.length <= targetLength, "arrayPadEnd: array too long");
  const newArray = array.slice();
  while (newArray.length < targetLength) {
    newArray.push(padValue);
  }
  return newArray;
}
