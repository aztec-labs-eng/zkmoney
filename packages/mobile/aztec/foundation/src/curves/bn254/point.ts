import { BarretenbergNative } from '@aztec/bb.js';

import { Fq, Fr } from './field.js';

const BN254_G1_GEN_X = Buffer.from('0000000000000000000000000000000000000000000000000000000000000001', 'hex');
const BN254_G1_GEN_Y = Buffer.from('0000000000000000000000000000000000000000000000000000000000000002', 'hex');
const BN254_G2_GEN_X0 = Buffer.from('1800deef121f1e76426a00e5e718d35cd548f1234a4f7954c7e93ac14c70d8ed', 'hex');
const BN254_G2_GEN_X1 = Buffer.from('198e9393920d483a7260bfb731fb5d25f1aa493335a9e71297e485b7aef312c2', 'hex');
const BN254_G2_GEN_Y0 = Buffer.from('12c85ea5db8c6deb4aab71808dcb408fe3d1e7690c43d37b4ce6cc0166fa7daa', 'hex');
const BN254_G2_GEN_Y1 = Buffer.from('090689d0585ff075ec9e99ad690c3395bc4b313370b38ef355acddb9e557b753', 'hex');

/**
 * BN254 G1 point using foundation field classes.
 * Represents a point on the BN254 elliptic curve in affine coordinates.
 */
export class Bn254G1Point {
  constructor(
    public readonly x: Fq,
    public readonly y: Fq,
  ) {}

  async isOnCurve(): Promise<boolean> {
    const api = await BarretenbergNative.initSingleton();
    return api.eccBn254G1IsOnCurve(Buffer.concat([this.x.toBuffer(), this.y.toBuffer()]));
  }

  /**
   * Get the generator point for BN254 G1, or perform scalar multiplication.
   * When called without arguments, returns the base generator point.
   * When called with a scalar, returns scalar * generator (useful for public key derivation).
   */
  static async generator(scalar?: Fr): Promise<Bn254G1Point> {
    const gen = Buffer.concat([BN254_G1_GEN_X, BN254_G1_GEN_Y]);
    if (!scalar) {
      return Bn254G1Point.fromBuffer(gen);
    }
    const api = await BarretenbergNative.initSingleton();
    const result = await api.eccBn254G1Mul(gen, scalar.toBuffer());
    return Bn254G1Point.fromBuffer(Buffer.from(result));
  }

  /**
   * Decompress a BN254 G1 point from compressed form (32 bytes).
   */
  static async fromCompressed(compressed: Buffer): Promise<Bn254G1Point> {
    if (compressed.length !== 32) {
      throw new Error('Invalid compressed point length');
    }
    const isOdd = (compressed[0] & 0x80) !== 0;
    const xBytes = Buffer.from(compressed);
    xBytes[0] &= 0x7f;
    const x = Fq.fromBuffer(xBytes);

    const xSqrt = await x.sqrt();
    if (!xSqrt) {
      throw new Error('Cannot decompress: x coordinate not on curve');
    }
    // TODO: properly solve for y from x^3 + 3 and check sign
    return new Bn254G1Point(x, xSqrt);
  }

  /**
   * Compress this BN254 G1 point to 32 bytes.
   */
  compress(): Buffer {
    const xBytes = Buffer.from(this.x.toBuffer());
    const yLsb = this.y.toBigInt() & 1n;
    if (yLsb === 1n) {
      xBytes[0] |= 0x80;
    }
    return xBytes;
  }

  static fromBuffer(buf: Buffer): Bn254G1Point {
    return new Bn254G1Point(Fq.fromBuffer(buf.subarray(0, 32)), Fq.fromBuffer(buf.subarray(32, 64)));
  }

  equals(other: Bn254G1Point): boolean {
    return this.x.equals(other.x) && this.y.equals(other.y);
  }

  toString(): string {
    return `Bn254G1Point(x: ${this.x.toString()}, y: ${this.y.toString()})`;
  }
}

/**
 * BN254 G2 point using foundation field classes.
 * Represents a point on the BN254 G2 curve (twist curve) in affine coordinates.
 * G2 points use extension field coordinates (Fq2).
 */
export class Bn254G2Point {
  constructor(
    public readonly x: [Fq, Fq],
    public readonly y: [Fq, Fq],
  ) {}

  /**
   * Get the generator point for BN254 G2, or perform scalar multiplication.
   * When called without arguments, returns the base generator point.
   * When called with a scalar, returns scalar * generator.
   */
  static async generator(scalar?: Fr): Promise<Bn254G2Point> {
    const gen = Buffer.concat([BN254_G2_GEN_X0, BN254_G2_GEN_X1, BN254_G2_GEN_Y0, BN254_G2_GEN_Y1]);
    if (!scalar) {
      return Bn254G2Point.fromBuffer(gen);
    }
    const api = await BarretenbergNative.initSingleton();
    const result = await api.eccBn254G2Mul(gen, scalar.toBuffer());
    return Bn254G2Point.fromBuffer(Buffer.from(result));
  }

  static fromBuffer(buf: Buffer): Bn254G2Point {
    return new Bn254G2Point(
      [Fq.fromBuffer(buf.subarray(0, 32)), Fq.fromBuffer(buf.subarray(32, 64))],
      [Fq.fromBuffer(buf.subarray(64, 96)), Fq.fromBuffer(buf.subarray(96, 128))],
    );
  }

  equals(other: Bn254G2Point): boolean {
    return (
      this.x[0].equals(other.x[0]) &&
      this.x[1].equals(other.x[1]) &&
      this.y[0].equals(other.y[0]) &&
      this.y[1].equals(other.y[1])
    );
  }

  toString(): string {
    return `Bn254G2Point(x: (${this.x[0].toString()}, ${this.x[1].toString()}), y: (${this.y[0].toString()}, ${this.y[1].toString()}))`;
  }
}
