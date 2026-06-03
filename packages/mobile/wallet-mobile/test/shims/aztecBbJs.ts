import { Buffer } from "node:buffer"

/**
 * Node-side Vitest shim for the mobile `@aztec/bb.js` fork.
 *
 * The mobile foundation fork imports `@aztec/bb.js` at module load, even for
 * pure-JS paths like sha256. CI does not build bb-rn's generated `dest/`
 * before wallet-mobile unit tests, so Vite needs a resolvable module here.
 * Anything that actually needs native Barretenberg should fail loudly in this
 * harness and live in a native-backed integration suite.
 */
export class BarretenbergNative {
  static async initSingleton(): Promise<never> {
    throw new Error(
      "@aztec/bb.js native Barretenberg is not available in wallet-mobile Vitest",
    )
  }
}

export class BarretenbergApiNative {}

export class Fr {
  static ZERO = new Fr(0n)
  static SIZE_IN_BYTES = 32

  private readonly value: Buffer

  constructor(value: Uint8Array | Buffer | bigint = 0n) {
    if (typeof value === "bigint") {
      const hex = value.toString(16).padStart(Fr.SIZE_IN_BYTES * 2, "0")
      this.value = Buffer.from(hex.slice(-Fr.SIZE_IN_BYTES * 2), "hex")
    } else {
      this.value = Buffer.from(value)
    }
  }

  static fromBuffer(buffer: Uint8Array | Buffer): Fr {
    return new Fr(buffer)
  }

  toBuffer(): Buffer {
    return Buffer.from(this.value)
  }
}

export function randomBytes(): never {
  throw new Error("@aztec/bb.js randomBytes is not available in wallet-mobile Vitest")
}

export class Crs {}
export class GrumpkinCrs {}

export type ProgressCallback = (message: string) => void
