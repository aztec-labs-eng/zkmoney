import { FeeJuicePaymentMethod, PXE, SendMethodOptions } from "@aztec/aztec.js"
import { GasSettings } from "@aztec/stdlib/gas"
import { ObsidionFeeJuicePaymentMethod } from "../fee/obsidion_feepayment_method.js"
import { FEE_MULTIPLIER } from "../utils/constants.js"
import { ContractService } from "../services/ContractService.js"
import { assert } from "ts-essentials"
import {
  getSponsoredFeePaymentMethod,
  SponsoredFeePaymentMethod,
} from "./sponsored_feepayment_method.js"

export async function getPaymentOptions(isObsidionDeployerSender = false, network?: string) {
  const contractServiceInstance = ContractService.getInstance()
  const fpcAddress = await contractServiceInstance.getContractAddress("obsidionDeployerFPC")
  assert(fpcAddress, "FPC address not found")

  const pxe = contractServiceInstance.getPXE()

  if (network === "sandbox") {
    const paymentMethod: SponsoredFeePaymentMethod = await getSponsoredFeePaymentMethod(pxe)
    return {
      fee: {
        paymentMethod: paymentMethod,
      },
    }
  }

  console.log("fpcAddress: ", fpcAddress.toString())

  // if the tx is sent by the obsidion deployer, e.g. deployment, use the fee juice payment method
  // otherwise, use the obsidion fee juice payment method
  const paymentMethod = isObsidionDeployerSender
    ? new FeeJuicePaymentMethod(fpcAddress)
    : new ObsidionFeeJuicePaymentMethod(fpcAddress, pxe)
  const gasSettings = GasSettings.default({
    maxFeesPerGas: (await pxe.getCurrentBaseFees()).mul(FEE_MULTIPLIER),
  })
  const options: SendMethodOptions = {
    fee: { paymentMethod, gasSettings },
  }
  return options
}
