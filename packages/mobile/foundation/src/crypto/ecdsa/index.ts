import { numToInt32BE } from '../../serialize/index.js';
import { Buffer } from 'buffer';

import { concatenateUint8Arrays } from '../serialize.js';
import { EcdsaSignature } from './signature.js';
import { BarretenbergSyncTest } from 'bb-rn.js';

export * from './signature.js';

/**
 * ECDSA signature construction and helper operations.
 * TODO: Replace with codegen api on bb.js.
 */
export class Ecdsa {
  constructor(private curve: 'secp256k1' | 'secp256r1' = 'secp256k1') {}
  /**
   * Computes a secp256k1 public key from a private key.
   * @param privateKey - Secp256k1 private key.
   * @returns A secp256k1 public key.
   */
  public async computePublicKey(privateKey: Buffer): Promise<Buffer> {
    const api = await BarretenbergSyncTest.initSingleton();
    return Buffer.from(await api.ecdsaComputePublicKey(privateKey));
  }

  /**
   * Constructs an ECDSA signature given a msg and a private key.
   * @param msg - Message over which the signature is constructed.
   * @param privateKey - The secp256k1 private key of the signer.
   * @returns An ECDSA signature of the form (r, s, v).
   */
  public async constructSignature(msg: Uint8Array, privateKey: Buffer) {
    const api = await BarretenbergSyncTest.initSingleton();
    const messageArray = concatenateUint8Arrays([numToInt32BE(msg.length), msg]);
    const signature = await api.ecdsaConstructSignature(messageArray, privateKey);
    return new EcdsaSignature(
      Buffer.from(signature.slice(0, 32)),
      Buffer.from(signature.slice(32, 64)),
      Buffer.from(signature.slice(64, 65)),
    );
  }

  /**
   * Recovers a secp256k1 public key from an ECDSA signature (similar to ecrecover).
   * @param msg - Message over which the signature was constructed.
   * @param sig - The ECDSA signature.
   * @returns The secp256k1 public key of the signer.
   */
  public async recoverPublicKey(msg: Uint8Array, sig: EcdsaSignature): Promise<Buffer> {
    const api = await BarretenbergSyncTest.initSingleton();
    const messageArray = concatenateUint8Arrays([numToInt32BE(msg.length), msg]);
    return Buffer.from(await api.ecdsaRecoverPublicKey(messageArray, sig.r, sig.s, sig.v));
  }

  /**
   * Verifies and ECDSA signature given a secp256k1 public key.
   * @param msg - Message over which the signature was constructed.
   * @param pubKey - The secp256k1 public key of the signer.
   * @param sig - The ECDSA signature.
   * @returns True or false.
   */
  public async verifySignature(msg: Uint8Array, pubKey: Buffer, sig: EcdsaSignature) {
    const api = await BarretenbergSyncTest.initSingleton();
    const messageArray = concatenateUint8Arrays([numToInt32BE(msg.length), msg]);
    return await api.ecdsaVerifySignature(messageArray, pubKey, sig.r, sig.s, sig.v);
  }
}
