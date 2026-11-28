import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { loadContractArtifact } from "@aztec-labs/stdlib/abi"
import { getSponsoredFPCInstance, ObsidionFeeJuicePaymentMethod } from "@obsidion/sdk"
// Local sandbox uses Aztec's canonical SponsoredFPC (auto-deployed by
// `aztec start --local-network`).
import { SponsoredFPCContractArtifact as LocalSponsorFPCContractArtifact } from "@aztec-labs/noir-contracts.js/SponsoredFPC"
// Testnet has its own SponsorFPC pinned in this repo: after Aztec SDK bumps
// the canonical artifact's class id drifts, but the on-chain testnet instance
// still matches this pinned JSON. PXE's registerContract validates
// `hash(artifact) === instance.currentContractClassId`, so the artifact must
// match the deployment target.
import TestnetSponsorFPCArtifactJson from "../../../../contracts/src/artifacts/target/sponsor_fpc/sponsor_fpc-SponsorFPC.json" with { type: "json" }
import { SponsoredFeePaymentMethod, type FeePaymentMethod } from "@aztec-labs/aztec.js/fee"
import { Gas, GasSettings } from "@aztec-labs/stdlib/gas"
import type { ObsidionWalletBackend } from "@obsidion/sdk/backend"
import type { NoirCompiledContract } from "@aztec-labs/stdlib/noir"

const TestnetSponsorFPCContractArtifact = loadContractArtifact(
  TestnetSponsorFPCArtifactJson as unknown as NoirCompiledContract,
)

/** Registers a sponsored FPC on the wallet's PXE and returns a payment method that pays through it. */
export class FPCDeployer {
  constructor(private wallet: ObsidionWalletBackend) {}

  /**
   * Register Aztec's existing Sponsored FPC and get its payment method.
   *
   * This is used for bootstrapping on testnet/mainnet where we need to use
   * Aztec's existing Sponsored FPC to pay for deploying our own contracts
   * (including our own Sponsored FPC).
   *
   * Will be removed once Aztec stops deploying Sponsored FPC.
   * Can't be usable in mainnet.
   *
   * @param overrideAddress - Explicit FPC address to register. In practice
   *   this is an FPC we deployed ourselves (from the registry) whose class
   *   id matches our repo-pinned `sponsor_fpc` artifact, so it is registered
   *   with that artifact; without one, Aztec's canonical artifact is used.
   * @returns SponsoredFeePaymentMethod for our deployed Sponsored FPC
   */
  async registerAndGetExistingSponsoredFPC(overrideAddress?: string): Promise<FeePaymentMethod> {
    console.log("🔗 Registering Aztec's existing Sponsored FPC...")

    const artifact = overrideAddress
      ? TestnetSponsorFPCContractArtifact
      : LocalSponsorFPCContractArtifact

    if (overrideAddress) {
      // Use the provided address directly (e.g., Aztec team's announced address)
      const address = AztecAddress.fromStringUnsafe(overrideAddress)
      console.log(`   Using override FPC address: ${address.toString()}`)

      // Still need to register the contract on PXE so simulation can resolve it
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

    // Compute the deterministic SponsoredFPC address and register it on PXE
    const existingSponsoredFPCInstance = await getSponsoredFPCInstance()
    const fpcAddress = existingSponsoredFPCInstance.address
    console.log(`   Computed SponsoredFPC address: ${fpcAddress.toString()}`)

    // Verify the contract exists on the node before registering
    const instance = await this.wallet.node.getContract(fpcAddress)
    if (instance) {
      await this.wallet.pxe.registerContractClass(artifact)
      await this.wallet.pxe.registerContract(instance)
      await this.wallet.pxe.registerContractClass(artifact)
      console.log(`   Registered SponsoredFPC on PXE`)
    } else {
      // Fall back to registering with the computed instance
      // (the node might not have it yet but PXE needs it for fee simulation)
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
