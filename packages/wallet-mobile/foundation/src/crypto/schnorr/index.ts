import { type GrumpkinScalar, Point } from '../../fields/index.js';
import { numToInt32BE } from '../../serialize/index.js';
import { Buffer } from 'buffer';

import { concatenateUint8Arrays } from '../serialize.js';
import { SchnorrSignature } from './signature.js';
import { getBBClient } from '../bb-client.js';

export * from './signature.js';

/**
 * Schnorr signature construction and helper operations.
 */
export class Schnorr {
  /**
   * Computes a grumpkin public key from a private key.
   * @param privateKey - The private key.
   * @returns A grumpkin public key.
   */
  public async computePublicKey(privateKey: GrumpkinScalar): Promise<Point> {
    const bbClient = getBBClient();
    const result = await bbClient.schnorrComputePublicKey(privateKey.toBuffer());
    return Point.fromBuffer(result);
  }

  /**
   * Constructs a Schnorr signature given a msg and a private key.
   * @param msg - Message over which the signature is constructed.
   * @param privateKey - The private key of the signer.
   * @returns A Schnorr signature of the form (s, e).
   */
  public async constructSignature(msg: Uint8Array, privateKey: GrumpkinScalar) {
    const bbClient = getBBClient();
    const messageArray = concatenateUint8Arrays([numToInt32BE(msg.length), msg]);
    const signature = await bbClient.schnorrConstructSignature(messageArray, privateKey.toBuffer());
    return new SchnorrSignature(Buffer.from([...signature.s, ...signature.e]));
  }

  /**
   * Verifies a Schnorr signature given a Grumpkin public key.
   * @param msg - Message over which the signature was constructed.
   * @param pubKey - The Grumpkin public key of the signer.
   * @param sig - The Schnorr signature.
   * @returns True or false.
   */
  public async verifySignature(msg: Uint8Array, pubKey: Point, sig: SchnorrSignature) {
    const bbClient = getBBClient();
    const messageArray = concatenateUint8Arrays([numToInt32BE(msg.length), msg]);
    return await bbClient.schnorrVerifySignature(messageArray, pubKey.toBuffer(), sig.s, sig.e);
  }
}
