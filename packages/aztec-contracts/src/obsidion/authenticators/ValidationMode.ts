/**
 * ValidationMode after nuke-lazy refactor.
 * 
 * Simplified to just track:
 * - isSetup: whether this is the first tx (setup entrypoint)
 * - pubkeyIndex: the pubkey index to use for normal txs
 */
export interface IValidationMode {
  /**
   * Whether this is a setup transaction (first tx for new account).
   * Setup tx uses entrypoint_setup which enables authenticator and installs pubkey.
   */
  readonly isSetup: boolean

  /**
   * The pubkey index to use in the auth witness.
   * - For setup: always 0 (first key installed at index 0)
   * - For normal: queried from authenticator contract
   */
  readonly pubkeyIndex: bigint
}

/**
 * Simplified ValidationMode implementation after nuke-lazy refactor.
 * 
 * Two modes:
 * - Setup: First tx, uses entrypoint_setup, pubkeyIndex = 0
 * - Normal: Subsequent txs, uses entrypoint, pubkeyIndex from query
 */
export class ValidationMode implements IValidationMode {
  private constructor(
    public readonly isSetup: boolean,
    public readonly pubkeyIndex: bigint,
  ) {}

  /**
   * Create a ValidationMode for setup (first transaction).
   * Uses entrypoint_setup, pubkeyIndex = 0.
   */
  static setup(): ValidationMode {
    return new ValidationMode(true, 0n)
  }

  /**
   * Create a ValidationMode for normal transactions.
   * Uses entrypoint, pubkeyIndex from query.
   * 
   * @param pubkeyIndex - The pubkey index to use (queried from authenticator)
   */
  static normal(pubkeyIndex: bigint): ValidationMode {
    return new ValidationMode(false, pubkeyIndex)
  }
}
