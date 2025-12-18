import { ExecutionPayload } from "@aztec/entrypoints/payload"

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
   * True when using a non-original authenticator or pubkey that requires
   * on-chain state.
   */
  readonly mustDeploy: boolean

  /**
   * Get the deployment payload if mustDeploy is true.
   * Returns undefined if mustDeploy is false or no factory is set.
   */
  getDeployPayload(): Promise<ExecutionPayload | undefined>
}

/**
 * Implementation of validation mode with deployment payload support.
 * Manages the lazy validation state and optional deployment injection.
 */
export class ValidationMode implements IValidationMode {
  private deployPayloadFactory?: () => Promise<ExecutionPayload | undefined>
  private _mustDeploy: boolean

  constructor(public readonly isLazy: boolean, mustDeploy: boolean = false) {
    this._mustDeploy = mustDeploy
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
   */
  static lazy(): ValidationMode {
    return new ValidationMode(true, false)
  }

  /**
   * Create a ValidationMode for non-lazy validation without deployment.
   * Used when the authenticator is installed on-chain.
   */
  static nonLazy(): ValidationMode {
    return new ValidationMode(false, false)
  }

  /**
   * Create a ValidationMode for non-lazy validation that requires deployment.
   * Used when switching to a new authenticator that needs on-chain state.
   */
  static nonLazyWithDeploy(): ValidationMode {
    return new ValidationMode(false, true)
  }
}
