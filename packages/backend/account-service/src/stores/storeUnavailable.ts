export class CredentialStoreUnavailable extends Error {
  constructor(operation: string, cause: unknown) {
    super(`credential store unavailable during ${operation}`, { cause })
    this.name = "CredentialStoreUnavailable"
  }
}
