import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  findRegistrationMessage,
  readPortalChainIdentity,
  registrationInbox,
  type ClaimFpcGateWitness,
  type ObsidionWallet,
} from "@obsidion/sdk"
import { deriveBootstrapKey } from "../../oxide/oxideAccountKeys"
import { registrationKeyProof } from "../../oxide/metadataMigrationBinding"
import type { OnboardingKeys } from "../registration/onboardingKeys"
import type { RegistrationPage } from "../registration/registrationFacts"
import type { VerifiedOxideIdentity } from "../../oxide/oxideIdentityGeneration"
import type { Hex } from "viem"
import { rollupScanFloor } from "../../oxide/deploymentScanRange"
import { WalletError } from "../errors"

export interface RegistrationRailDeps {
  wallet: ObsidionWallet
  page: Pick<RegistrationPage, "config" | "chain">
  identity: VerifiedOxideIdentity | undefined
  generation: { fpcAddress: string; namePortal: string }
}

export type RegistrationPending =
  | { pending: "message" }
  | { pending: "import"; messageHash: Fr }
  | { pending: "read-error" }

export type RegistrationGate = { gate: ClaimFpcGateWitness } | RegistrationPending

export const registrationPendingError = (state: RegistrationPending) =>
  new WalletError("registration.pending", "your registration has not reached the network yet", {
    data:
      state.pending === "import"
        ? { pending: state.pending, messageHash: state.messageHash.toString() }
        : { pending: state.pending },
  })

export async function registrationGateWitness(
  deps: RegistrationRailDeps,
  keys: Pick<OnboardingKeys, "secretKey">,
): Promise<RegistrationGate> {
  if (!deps.identity) return { pending: "message" }
  const { nameHash } = deps.identity
  const publicClient = deps.page.chain.l1Client()
  const [{ l1ChainId, rollupVersion }, { inboxAddress }] = await Promise.all([
    deps.wallet.getNodeIdentity(),
    readPortalChainIdentity(
      publicClient,
      deps.page.config.oxideProfile.portal as Hex,
      deps.page.config.l1ChainId,
    ),
  ])

  const message = await findRegistrationMessage(
    registrationInbox(publicClient, inboxAddress as Hex),
    deps.wallet.node,
    {
      fpc: AztecAddress.fromStringUnsafe(deps.generation.fpcAddress),
      namePortal: EthAddress.fromString(deps.generation.namePortal),
      bootstrap: EthAddress.fromString(deriveBootstrapKey(keys.secretKey).address),
      nameHash: Buffer.from(nameHash.replace(/^0x/, ""), "hex"),
      rollupVersion,
      l1ChainId,
    },
    { fromBlock: await rollupScanFloor(deps.page.chain, publicClient, String(rollupVersion)) },
  )
  if (!message) return { pending: "message" }
  if (message.status === "pending") return { pending: "import", messageHash: message.messageHash }
  return {
    gate: {
      kind: "registration",
      ...registrationKeyProof(keys.secretKey, nameHash),
      leafIndex: new Fr(message.leafIndex),
    },
  }
}
