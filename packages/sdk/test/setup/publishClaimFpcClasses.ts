import { publishContractClass } from "@aztec/aztec.js/deployment"
import { getContractClassFromArtifact } from "@aztec/stdlib/contract"
import { getClaimFPCArtifact } from "../utils/claimFpcFixture.js"
import { getTokenArtifact, setupTest } from "../utils/helper.js"

/**
 * Publishes the classes the ClaimFPC files deploy before their workers start. Files running side
 * by side would otherwise race to publish the same class, and all but the first fail on its
 * nullifier; a deploy skips publication once the class is public.
 */
export default async function publishClaimFpcClasses() {
  const { wallet, accounts, sponsoredFeePaymentMethod } = await setupTest()
  for (const artifact of [await getTokenArtifact(), await getClaimFPCArtifact()]) {
    const { id } = await getContractClassFromArtifact(artifact)
    if ((await wallet.getContractClassMetadata(id)).isContractClassPubliclyRegistered) continue
    await (
      await publishContractClass(wallet, artifact)
    ).send({ from: accounts[0]!.getAddress(), fee: { paymentMethod: sponsoredFeePaymentMethod } })
  }
}
