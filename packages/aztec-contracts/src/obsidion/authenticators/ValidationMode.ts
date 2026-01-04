import { Fr } from "@aztec/aztec.js/fields"

/**
 * Configuration for non-lazy validation setup requirements.
 * Determined by querying on-chain state.
 */
export interface NonLazySetupConfig {
  /** The pubkey index to use (queried from authenticator contract) */
  pubkeyIndex: bigint
  /** Whether enable_authenticator needs to be called on account */
  needsEnableAuthenticator: boolean
  /** Whether install needs to be called on authenticator module */
  needsInstallPubkey: boolean
}

/**
 * Interface representing validation mode configuration.
 * Controls lazy validation behavior.
 */
export interface IValidationMode {
  /**
   * Whether lazy validation is active.
   * True = pubkeys/classId derived from witness (original authenticator + pubkey).
   * False = pubkeys/classId read from on-chain storage.
   */
  readonly isLazy: boolean

  /**
   * Whether setup is required (deploy, enable, install).
   * Derived from isLazy: mustSetup = !isLazy
   */
  readonly mustSetup: boolean

  /**
   * The account contract class ID (only relevant when isLazy=true).
   * Returns Fr.ZERO when not in lazy mode.
   */
  readonly classId: Fr

  /**
   * The pubkey index to use in the auth witness.
   * - For lazy mode: always 0n (index 0 reserved for lazy)
   * - For non-lazy mode: queried from authenticator contract (>= 1)
   */
  readonly pubkeyIndex: bigint

  /**
   * Whether enable_authenticator needs to be called on account.
   * Only relevant for non-lazy mode.
   */
  readonly needsEnableAuthenticator: boolean

  /**
   * Whether install needs to be called on authenticator module.
   * Only relevant for non-lazy mode.
   */
  readonly needsInstallPubkey: boolean

  /**
   * Whether lazy mode needs to be initialized (first lazy tx).
   * Only relevant for lazy mode. Set to true on first lazy tx, false thereafter.
   */
  readonly needsInitLazy: boolean

  /**
   * Mark lazy mode as initialized (call after first successful lazy tx).
   */
  markLazyInitialized(): void
}

/**
 * Implementation of validation mode.
 * Manages the lazy validation state.
 *
 * Logic: isLazy = original authenticator + original pubkey
 *        mustSetup = !isLazy (anything changed requires setup)
 */
export class ValidationMode implements IValidationMode {
  private _needsInitLazy: boolean

  private constructor(
    public readonly isLazy: boolean,
    public readonly classId: Fr,
    public readonly pubkeyIndex: bigint,
    public readonly needsEnableAuthenticator: boolean,
    public readonly needsInstallPubkey: boolean,
    needsInitLazy: boolean,
  ) {
    this._needsInitLazy = needsInitLazy
  }

  /**
   * Whether lazy mode needs to be initialized (first lazy tx).
   * This is mutable - after a successful lazy tx, it should be set to false.
   */
  get needsInitLazy(): boolean {
    return this._needsInitLazy
  }

  /**
   * Mark lazy mode as initialized (call after first successful lazy tx).
   */
  markLazyInitialized(): void {
    this._needsInitLazy = false
  }

  get mustSetup(): boolean {
    // mustSetup is the inverse of isLazy
    // lazy (original auth + key) = no setup needed
    // non-lazy (anything changed) = may need setup
    return !this.isLazy
  }

  // Alias for backward compatibility
  get mustDeploy(): boolean {
    return this.mustSetup
  }

  /**
   * Create a ValidationMode for lazy validation (original authenticator + pubkey).
   * isLazy=true, mustSetup=false, pubkeyIndex=0, no enable/install needed
   *
   * @param classId - The account contract class ID
   * @param needsInitLazy - Whether lazy mode needs to be initialized (first lazy tx)
   */
  static lazy(classId: Fr, needsInitLazy: boolean = true): ValidationMode {
    return new ValidationMode(
      true, // isLazy
      classId,
      0n, // pubkeyIndex = 0 for lazy
      false, // needsEnableAuthenticator
      false, // needsInstallPubkey
      needsInitLazy,
    )
  }

  /**
   * Create a ValidationMode for non-lazy validation.
   * isLazy=false, mustSetup=true
   * Setup requirements are determined by querying on-chain state.
   *
   * @param config - Configuration from on-chain queries
   */
  static nonLazy(config: NonLazySetupConfig): ValidationMode {
    return new ValidationMode(
      false, // isLazy
      Fr.ZERO, // classId not used in non-lazy
      config.pubkeyIndex,
      config.needsEnableAuthenticator,
      config.needsInstallPubkey,
      false, // needsInitLazy not applicable for non-lazy
    )
  }
}
