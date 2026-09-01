/**
 * A credential store's own unavailability, as distinct from a credential that failed to verify.
 *
 * A verifier that must read a store to prove identity has a rejected query and a forged assertion
 * arrive at the same catch in the credential gate. Only a type can separate them: matching a pg
 * error code or message would misclassify the day either changes, and misclassifying permissively
 * would answer a forged credential with "try again".
 */
export class CredentialStoreUnavailable extends Error {
  constructor(operation: string, cause: unknown) {
    super(`credential store unavailable during ${operation}`, { cause })
    this.name = "CredentialStoreUnavailable"
  }
}
