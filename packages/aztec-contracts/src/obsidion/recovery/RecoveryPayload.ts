import { EncodedAppEntrypointCalls } from "@aztec/entrypoints/encoding"
import { Fr } from "@aztec/foundation/fields"
import { FunctionCall } from "@aztec/stdlib/abi"

// Keep in sync with Noir recovery_payload.nr
export const RECOVERY_MAX_CALLS = 5

/**
 * Convenience helper to build the same payload struct shape as Noir `RecoveryPayload`.
 *
 * Note: On the Noir side, RecoveryPayload is structurally identical to AppPayload:
 * - function_calls: [FunctionCall; 5]
 * - tx_nonce: Field
 */
export class RecoveryPayload {
  private constructor(
    public readonly encodedCalls: EncodedAppEntrypointCalls,
    public readonly txNonce: Fr,
  ) {}

  static async fromCalls(calls: FunctionCall[], txNonce?: Fr): Promise<RecoveryPayload> {
    const nonce = txNonce ?? Fr.random()
    // EncodedAppEntrypointCalls is responsible for padding to RECOVERY_MAX_CALLS.
    const encoded = await EncodedAppEntrypointCalls.create(calls, nonce)
    return new RecoveryPayload(encoded, nonce)
  }

  /**
   * Outer hash = RecoveryPayload.hash() (per your design).
   *
   * This is the message hash that the recovery module will use to load its auth witness and capsules.
   */
  async hash(): Promise<Fr> {
    return await this.encodedCalls.hash()
  }

  /**
   * Returns the struct expected by the account recovery entrypoints.
   */
  toAbiArg(): EncodedAppEntrypointCalls {
    return this.encodedCalls
  }
}
