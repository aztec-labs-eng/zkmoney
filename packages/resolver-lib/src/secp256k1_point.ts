import { toBigIntBE, toBufferBE } from '@aztec-labs/foundation/bigint-buffer';
import { keccak256 } from '@aztec-labs/foundation/crypto/keccak';
import { EthAddress } from '@aztec-labs/foundation/eth-address';

import { secp256k1 } from './libsecp256k1.js';

export const SECP256K1_ORDER = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

export type Secp256k1Coordinates = { x: bigint; y: bigint };

export class Secp256k1Point {
  constructor(
    public readonly x: bigint,
    public readonly y: bigint,
  ) {}

  static fromSec1(bytes: Uint8Array): Secp256k1Point {
    const uncompressed = secp256k1.publicKeyConvert(bytes, false);
    return new Secp256k1Point(
      toBigIntBE(Buffer.from(uncompressed.subarray(1, 33))),
      toBigIntBE(Buffer.from(uncompressed.subarray(33, 65))),
    );
  }

  assertOnCurve(): void {
    if (!secp256k1.publicKeyVerify(this.toSec1())) {
      throw new Error('point not on curve');
    }
  }

  toCoordinates(): Secp256k1Coordinates {
    return { x: this.x, y: this.y };
  }

  toSec1(): Buffer {
    return Buffer.concat([Buffer.from([0x04]), toBufferBE(this.x, 32), toBufferBE(this.y, 32)]);
  }

  toEthAddress(): EthAddress {
    return EthAddress.fromBuffer(keccak256(this.toSec1().subarray(1)).subarray(12));
  }
}
