// import { AztecAddress, AztecNode, SendInteractionOptions } from "@aztec/aztec.js"
// import { GasSettings } from "@aztec/stdlib/gas"
// import { ObsidionFeeJuicePaymentMethod } from "../fee/obsidion_feepayment_method.js"
// import { FEE_MULTIPLIER } from "../utils/constants.js"
// import { ContractService, DEFAULT_CONTRACTS } from "../services/index.js"
// import { assert } from "ts-essentials"

// // export async function getPaymentOptions(
// //   from: AztecAddress,
// //   node: AztecNode,
// //   IsSentByObsidionDeployer = false,
// // ) {
// //   const contractServiceInstance = ContractService.getInstance()
// //   const fpcAddress = await contractServiceInstance.getContractAddress(
// //     DEFAULT_CONTRACTS.obsidionDeployerFPC,
// //   )
// //   assert(fpcAddress, "FPC address not found")

// //   const gasSettings = GasSettings.default({
// //     maxFeesPerGas: (await node.getCurrentBaseFees()).mul(FEE_MULTIPLIER),
// //   })

// //   // if the tx is sent by the obsidion deployer, e.g. deployment, use the fee juice payment method
// //   // otherwise, use the obsidion fee juice payment method
// //   const paymentMethod = !IsSentByObsidionDeployer
// //     ? new ObsidionFeeJuicePaymentMethod(fpcAddress, gasSettings)
// //     : undefined

// //   const options: SendInteractionOptions = {
// //     from,
// //     fee: { paymentMethod, gasSettings },
// //   }
// //   return options
// // }
