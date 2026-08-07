/**
 * A credential store's own unavailability, as distinct from a credential that failed to verify.
 *
 * Proving identity requires reading these stores, so a rejected query and a forged assertion arrive
 * at the same catch in the credential gate. Only a type can separate them: matching a pg error code
 * or message would misclassify the day either changes, and misclassifying permissively would answer
 * a forged credential with "try again".
 *
 * Carried by the four reads the gate performs, and nothing else — a rejection elsewhere has no
 * caller that must tell it apart from a verification failure.
 */
export class CredentialStoreUnavailable extends Error {
  constructor(operation: string, cause: unknown) {
    super(`credential store unavailable during ${operation}`, { cause })
    this.name = "CredentialStoreUnavailable"
  }
}

/**
 * Name a rejected credential-store query as unavailability. Wraps the QUERY only: a query that
 * resolves with no rows is an unknown key or an expired session, which the caller still reports as a
 * failed credential.
 */
export async function credentialStoreRead<T>(
  operation: string,
  query: () => Promise<T>,
): Promise<T> {
  try {
    return await query()
  } catch (err) {
    throw new CredentialStoreUnavailable(operation, err)
  }
}
