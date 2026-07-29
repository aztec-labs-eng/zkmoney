import { FeePaymentMethod } from "@aztec/aztec.js/fee"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { GasSettings } from "@aztec/stdlib/gas"
import { ExecutionPayload } from "@aztec/stdlib/tx"

/**
 * Names a PasswordFPC as fee payer while contributing no call of its own.
 *
 * Only for the transaction that deploys the FPC. There, `constructor_and_pay` raises the
 * fee-payer flag as part of the deployment and leaves setup open, and a `claim_and_end_setup`
 * appended after it credits the reserve before the fee settles. A payment method that emitted its
 * own call would land ahead of the deployment and close setup too early — every other tx uses
 * PasswordFPCPaymentMethod.
 */
export class PasswordFPCBootstrapPaymentMethod implements FeePaymentMethod {
  constructor(private paymentContract: AztecAddress, private gasSettings: GasSettings) {}

  getExecutionPayload(): Promise<ExecutionPayload> {
    return Promise.resolve(new ExecutionPayload([], [], [], [], this.paymentContract))
  }

  getAsset(): Promise<AztecAddress> {
    return Promise.resolve(this.paymentContract)
  }

  getFeePayer(): Promise<AztecAddress> {
    return Promise.resolve(this.paymentContract)
  }

  getGasSettings(): GasSettings | undefined {
    return this.gasSettings
  }
}
