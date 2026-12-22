import type { FeePaymentMethod } from "@aztec-labs/aztec.js/fee"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { GasSettings } from "@aztec-labs/stdlib/gas"
import { ExecutionPayload } from "@aztec-labs/stdlib/tx"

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
