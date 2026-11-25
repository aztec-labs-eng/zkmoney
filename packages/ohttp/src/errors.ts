/** Why the codec refused its input. The set is closed, so a caller can branch on `code`. */
export type OhttpErrorCode =
  | "keyConfig.malformed"
  | "keyConfig.unsupported"
  | "request.malformed"
  | "request.unknownKey"
  | "request.unsupportedSuite"
  | "request.openFailed"
  | "response.malformed"
  | "response.openFailed"
  | "response.alreadySealed"
  | "bhttp.malformed"
  | "bhttp.invalidPadding"

export class OhttpError extends Error {
  readonly code: OhttpErrorCode

  constructor(code: OhttpErrorCode, detail?: string, options?: ErrorOptions) {
    super(detail === undefined ? code : `${code}: ${detail}`, options)
    this.name = "OhttpError"
    this.code = code
  }
}
