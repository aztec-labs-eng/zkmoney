/** A ClaimFPC's config as a deployment publishes it: the shipped rails, over contracts no suite calls. */
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import { getHardcodedArtifact } from "@obsidion/sdk"
import { buildClaimFpcConfig } from "@obsidion/sdk/claim-fpc"

export const fpcArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.claimFpc)

export const claimFpcConfig = await buildClaimFpcConfig(fpcArtifact, {
  chainId: 31337,
  nameRegistry: `0x${"b1".repeat(20)}`,
  accountFactory: `0x${"b2".repeat(20)}`,
  accountImplementation: `0x${"b3".repeat(20)}`,
  namePortal: `0x${"b4".repeat(20)}`,
  registrationSIPAFactory: `0x${"b5".repeat(20)}`,
  relayLedger: `0x${"0e".repeat(32)}`,
  domainOwnerPubKey: `0x04${"b6".repeat(64)}`,
  namePortalRecipient: `0x${"0f".repeat(32)}`,
  migrationClaimDeadline: 4_102_444_800n,
})
