import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { loadContractArtifact } from "@aztec-labs/stdlib/abi"
import { getSponsoredFPCInstance, ObsidionFeeJuicePaymentMethod } from "@obsidion/sdk"
import { SponsoredFPCContractArtifact as LocalSponsorFPCContractArtifact } from "@aztec-labs/noir-contracts.js/SponsoredFPC"
import TestnetSponsorFPCArtifactJson from "../../../../contracts/src/artifacts/target/sponsor_fpc/sponsor_fpc-SponsorFPC.json" with { type: "json" }
import { SponsoredFeePaymentMethod, type FeePaymentMethod } from "@aztec-labs/aztec.js/fee"
import { Gas, GasSettings } from "@aztec-labs/stdlib/gas"
import type { ObsidionWalletBackend } from "@obsidion/sdk/backend"
import type { NoirCompiledContract } from "@aztec-labs/stdlib/noir"

const TestnetSponsorFPCContractArtifact = loadContractArtifact(
  TestnetSponsorFPCArtifactJson as unknown as NoirCompiledContract,
)

export class FPCDeployer {
  constructor(private wallet: ObsidionWalletBackend) {}

  async registerAndGetExistingSponsoredFPC(overrideAddress?: string): Promise<FeePaymentMethod> {
    console.log("🔗 Registering Aztec's existing Sponsored FPC...")

    const artifact = overrideAddress
      ? TestnetSponsorFPCContractArtifact
      : LocalSponsorFPCContractArtifact

    if (overrideAddress) {
      const address = AztecAddress.fromStringUnsafe(overrideAddress)
      console.log(`   Using override FPC address: ${address.toString()}`)

      const instance = await this.wallet.node.getContract(address)
      if (instance) {
        await this.wallet.pxe.registerContractClass(artifact)
        await this.wallet.pxe.registerContract(instance)
        await this.wallet.pxe.registerContractClass(artifact)
        console.log(`   Registered override FPC on PXE`)
      } else {
        console.warn(`   WARNING: Could not fetch contract instance for ${address} from node`)
      }

      const gasSettings = GasSettings.fallback({
        maxFeesPerGas: await this.wallet.node.getCurrentMinFees(),
        gasLimits: Gas.from((await this.wallet.node.getNodeInfo()).txsLimits.gas),
      })
      return new ObsidionFeeJuicePaymentMethod(address, gasSettings)
    }

    const existingSponsoredFPCInstance = await getSponsoredFPCInstance()
    const fpcAddress = existingSponsoredFPCInstance.address
    console.log(`   Computed SponsoredFPC address: ${fpcAddress.toString()}`)

    const instance = await this.wallet.node.getContract(fpcAddress)
    if (instance) {
      await this.wallet.pxe.registerContractClass(artifact)
      await this.wallet.pxe.registerContract(instance)
      await this.wallet.pxe.registerContractClass(artifact)
      console.log(`   Registered SponsoredFPC on PXE`)
    } else {
      await this.wallet.pxe.registerContractClass(artifact)
      await this.wallet.pxe.registerContract(existingSponsoredFPCInstance)
      await this.wallet.pxe.registerContractClass(artifact)
      console.log(`   Registered SponsoredFPC on PXE (from computed instance)`)
    }

    const paymentMethod = new SponsoredFeePaymentMethod(fpcAddress)
    console.log(`   SponsoredFPC ready: ${paymentMethod.getFeePayer().toString()}`)

    return paymentMethod
  }
}
