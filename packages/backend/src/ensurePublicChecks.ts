import { publishContractClass, publishInstance } from "@aztec/aztec.js/deployment"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import {
  PublicChecksArtifact,
  getStandardPublicChecks,
} from "@aztec/standard-contracts/public-checks"
import { STANDARD_PUBLIC_CHECKS_ADDRESS } from "@aztec/standard-contracts/public-checks/constants"
import type { ObsidionWalletBackend } from "@obsidion/sdk/backend"

/** Publishes Aztec PublicChecks (class + instance) if missing; registers on PXE. */
export async function ensurePublicChecksPublished(
  wallet: ObsidionWalletBackend,
  from: AztecAddress,
): Promise<void> {
  const { instance, contractClass } = await getStandardPublicChecks()
  const canonical = STANDARD_PUBLIC_CHECKS_ADDRESS.toString()
  if (!instance.address.equals(STANDARD_PUBLIC_CHECKS_ADDRESS)) {
    throw new Error(
      `PublicChecks instance address drift: expected ${canonical}, got ${instance.address.toString()}`,
    )
  }
  console.log(`   PublicChecks address: ${canonical}`)

  if (!(await wallet.getContractClassMetadata(contractClass.id)).isContractClassPubliclyRegistered) {
    console.log("   Publishing PublicChecks class...")
    await (await publishContractClass(wallet, PublicChecksArtifact)).send({ from })
  } else {
    console.log("   PublicChecks class already registered")
  }

  if (!(await wallet.getContractMetadata(instance.address)).isContractPublished) {
    console.log("   Publishing PublicChecks instance...")
    await publishInstance(wallet, instance).send({ from })
  } else {
    console.log("   PublicChecks instance already published")
  }

  await wallet.registerContract(instance, PublicChecksArtifact)
}
