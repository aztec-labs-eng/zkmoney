import { ExecutionPayload } from "@aztec/entrypoints/payload"
import { Fr } from "@aztec/foundation/fields"

/**
 * Interface representing validation mode configuration.
 * Controls lazy validation behavior and deployment payload injection.
 */
export interface IValidationMode {
  /**
   * Whether lazy validation is active.
   * True = pubkeys/classId derived from witness (original authenticator + pubkey).
   * False = pubkeys/classId read from on-chain storage.
   */
  readonly isLazy: boolean

  /**
   * Whether the account contract must be deployed.
   * Derived from isLazy: mustDeploy = !isLazy
   * Can be cleared after deployment payload is consumed.
   */
  readonly mustDeploy: boolean

  /**
   * The account contract class ID (only relevant when isLazy=true).
   * Returns Fr.ZERO when not in lazy mode.
   */
  readonly classId: Fr

  /**
   * Get the deployment payload if mustDeploy is true.
   * Returns undefined if mustDeploy is false or no factory is set.
   */
  getDeployPayload(): Promise<ExecutionPayload | undefined>
}

/**
 * Implementation of validation mode with deployment payload support.
 * Manages the lazy validation state and optional deployment injection.
 *
 * Logic: isLazy = original authenticator + original pubkey
 *        mustDeploy = !isLazy (anything changed requires deployment)
 */
export class ValidationMode implements IValidationMode {
  private deployPayloadFactory?: () => Promise<ExecutionPayload | undefined>
  private _mustDeploy: boolean

  private constructor(public readonly isLazy: boolean, public readonly classId: Fr) {
    // mustDeploy is simply the inverse of isLazy
    // lazy (original auth + key) = no deploy needed
    // non-lazy (anything changed) = must deploy
    this._mustDeploy = !isLazy
  }

  get mustDeploy(): boolean {
    return this._mustDeploy
  }

  /**
   * Set the factory function for creating deployment payloads.
   * Called by the wallet/account when mustDeploy requires deployment injection.
   */
  setDeployPayloadFactory(factory: () => Promise<ExecutionPayload | undefined>): void {
    this.deployPayloadFactory = factory
  }

  /**
   * Get the deployment payload if mustDeploy is true and a factory is set.
   * Returns undefined otherwise.
   * Clears mustDeploy after returning payload to prevent duplicate deployments.
   */
  async getDeployPayload(): Promise<ExecutionPayload | undefined> {
    if (!this._mustDeploy || !this.deployPayloadFactory) {
      return undefined
    }
    const payload = await this.deployPayloadFactory()
    // Clear after consuming to prevent duplicate deployments
    this._mustDeploy = false
    this.deployPayloadFactory = undefined
    return payload
  }

  /**
   * Create a ValidationMode for lazy validation (original authenticator + pubkey).
   * isLazy=true, mustDeploy=false, classId=provided
   */
  static lazy(classId: Fr): ValidationMode {
    return new ValidationMode(true, classId)
  }

  /**
   * Create a ValidationMode for non-lazy validation.
   * isLazy=false, mustDeploy=true, classId=ZERO
   * Used when authenticator or pubkey has changed from original.
   */
  static nonLazy(): ValidationMode {
    return new ValidationMode(false, Fr.ZERO)
  }
}
