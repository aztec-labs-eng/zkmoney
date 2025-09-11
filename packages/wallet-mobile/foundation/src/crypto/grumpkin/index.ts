import { Fr, type GrumpkinScalar, Point } from '../../fields/index.js';
import { Buffer } from 'buffer';
import { getBBClient } from '../bb-client.js';

/**
 * Grumpkin elliptic curve operations.
 */
export class Grumpkin {
  // prettier-ignore
  static generator = Point.fromBuffer(Buffer.from([
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x02, 0xcf, 0x13, 0x5e, 0x75, 0x06, 0xa4, 0x5d, 0x63,
    0x2d, 0x27, 0x0d, 0x45, 0xf1, 0x18, 0x12, 0x94, 0x83, 0x3f, 0xc4, 0x8d, 0x82, 0x3f, 0x27, 0x2c,
  ]));

  /**
   * Point generator
   * @returns The generator for the curve.
   */
  public generator(): Point {
    return Grumpkin.generator;
  }

  /**
   * Multiplies a point by a scalar (adds the point `scalar` amount of times).
   * @param point - Point to multiply.
   * @param scalar - Scalar to multiply by.
   * @returns Result of the multiplication.
   */
  public async mul(point: Point, scalar: GrumpkinScalar): Promise<Point> {
    const bbClient = getBBClient();
    const result = await bbClient.eccGrumpkinMul(point.toBuffer(), scalar.toBuffer());
    return Point.fromBuffer(result);
  }

  /**
   * Add two points.
   * @param a - Point a in the addition
   * @param b - Point b to add to a
   * @returns Result of the addition.
   */
  public async add(a: Point, b: Point): Promise<Point> {
    const bbClient = getBBClient();
    const result = await bbClient.eccGrumpkinAdd(a.toBuffer(), b.toBuffer());
    return Point.fromBuffer(result);
  }

  /**
   * Multiplies a set of points by a scalar.
   * @param points - Points to multiply.
   * @param scalar - Scalar to multiply by.
   * @returns Points multiplied by the scalar.
   */
  public async batchMul(points: Point[], scalar: GrumpkinScalar) {
    const pointBuffers = points.map(point => point.toBuffer());
    const bbClient = getBBClient();
    const results = await bbClient.eccGrumpkinBatchMul(pointBuffers, scalar.toBuffer());
    
    return results.map((result: Buffer) => Point.fromBuffer(result));
  }

  /**
   * Gets a random field element.
   * @returns Random field element.
   */
  public async getRandomFr(): Promise<Fr> {
    const bbClient = getBBClient();
    const result = await bbClient.eccGrumpkinGetRandomScalarModCircuitModulus();
    return Fr.fromBuffer(result);
  }

  /**
   * Converts a 512 bits long buffer to a field.
   * @param uint512Buf - The buffer to convert.
   * @returns Buffer representation of the field element.
   */
  public async reduce512BufferToFr(uint512Buf: Buffer): Promise<Fr> {
    const bbClient = getBBClient();
    const result = await bbClient.eccGrumpkinReduce512BufferModCircuitModulus(uint512Buf);
    return Fr.fromBuffer(result);
  }
}
