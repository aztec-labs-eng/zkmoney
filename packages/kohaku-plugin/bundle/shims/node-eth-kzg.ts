/** Browser stand-in for the native KZG addon `@aztec-labs/blob-lib` imports; no plugin flow runs KZG. */
export const BYTES_PER_FIELD_ELEMENT = 32
export const BYTES_PER_BLOB = 4096 * BYTES_PER_FIELD_ELEMENT
export const BYTES_PER_COMMITMENT = 48

export class DasContextJs {
  static create(): DasContextJs {
    throw new Error("KZG is not available in the browser")
  }
  private constructor() {}
}
