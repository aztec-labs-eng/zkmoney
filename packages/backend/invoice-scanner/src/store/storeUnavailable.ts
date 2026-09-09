/**
 * A store's own unavailability, as distinct from a credential that failed to verify.
 *
 * The credential gate reads a store to resolve the tenant, so a rejected query and a forged
 * assertion otherwise arrive at the same catch. Only a type separates them: answering a forged
 * credential with "try again", or an outage with "your identity is invalid", is the same bug twice.
 */
export class CredentialStoreUnavailable extends Error {
  constructor(operation: string, cause: unknown) {
    super(`credential store unavailable during ${operation}`, { cause })
    this.name = "CredentialStoreUnavailable"
  }
}
