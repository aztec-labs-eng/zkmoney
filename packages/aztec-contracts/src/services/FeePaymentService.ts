import { AztecAddress, FeeJuicePaymentMethod, PXE, SendMethodOptions } from "@aztec/aztec.js"
import { GasSettings } from "@aztec/stdlib/gas"
import { ObsidionFeeJuicePaymentMethod } from "../fee/obsidion_feepayment_method.js"
import { FEE_MULTIPLIER } from "../utils/constants.js"

export class FeePaymentService {
  private pxe: PXE
  private fpcAddress: AztecAddress
  constructor(pxe: PXE, fpcAddress: AztecAddress) {
    this.pxe = pxe
    this.fpcAddress = fpcAddress
  }

  public async getPaymentOptions(isObsidionDeployerSender = false) {
    console.log("fpcAddress: ", this.fpcAddress.toString())

    // if the tx is sent by the obsidion deployer, use the fee juice payment method
    // otherwise, use the obsidion fee juice payment method
    const paymentMethod = isObsidionDeployerSender
      ? new FeeJuicePaymentMethod(this.fpcAddress)
      : new ObsidionFeeJuicePaymentMethod(this.fpcAddress, this.pxe)
    const gasSettings = GasSettings.default({
      maxFeesPerGas: (await this.pxe.getCurrentBaseFees()).mul(FEE_MULTIPLIER),
    })
    const options: SendMethodOptions = {
      fee: { paymentMethod, gasSettings },
    }
    return options
  }
}
