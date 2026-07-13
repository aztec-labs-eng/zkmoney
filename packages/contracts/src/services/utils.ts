import { ContractArtifact } from "@aztec/stdlib/abi"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import type { ContractServiceOptions, ContractName } from "@obsidion/core/types"

import OidcKeyRegistryContractArtifactJson from "../artifacts/target/oidc_key_registry/oidc_key_registry-OidcKeyRegistry.json" with { type: "json" }
import IdentityRegistryContractArtifactJson from "../artifacts/target/identity_registry/identity_registry-IdentityRegistry.json" with { type: "json" }
import SponsorFPCContractArtifactJson from "../artifacts/target/sponsor_fpc/sponsor_fpc-SponsorFPC.json" with { type: "json" }
import AssertedTokenContractArtifactJson from "../artifacts/target/oxide_token_contract/oxide_token_contract-OxideToken.json" with { type: "json" }
import ObsidionFPCContractArtifactJson from "../artifacts/target/obsidion_fpc/obsidion_fpc-ObsidionFPC.json" with { type: "json" }
import ObsidionAccountAlphaArtifactJson from "../artifacts/target/alpha_account/obsidion_alpha_account-ObsidionAccountAlpha.json" with { type: "json" }
import ObsidionAccountAlphaTestArtifactJson from "../artifacts/target/alpha_account_test/obsidion_alpha_account_test-ObsidionAccountAlphaTest.json" with { type: "json" }
import ObsidionAccountAlphaSimulatedArtifactJson from "../artifacts/target/alpha_account_simulated/obsidion_alpha_account_simulated-ObsidionAccountAlphaSimulated.json" with { type: "json" }
import PaylinkDirectContractArtifactJson from "../artifacts/target/paylink_direct/paylink_direct-PaylinkDirect.json" with { type: "json" }
import PaylinkEmailContractArtifactJson from "../artifacts/target/paylink_email/paylink_email-PaylinkEmail.json" with { type: "json" }
import PaylinkTwitterContractArtifactJson from "../artifacts/target/paylink_twitter/paylink_twitter-PaylinkTwitter.json" with { type: "json" }
import PaylinkZKPNameContractArtifactJson from "../artifacts/target/paylink_zkp_name/paylink_zkp_name-PaylinkZKPName.json" with { type: "json" }
import PasswordFPCContractArtifactJson from "../artifacts/target/password_fpc/password_fpc-PasswordFPC.json" with { type: "json" }
import SIPABroadcasterContractArtifactJson from "../artifacts/target/sipa_broadcaster_contract/sipa_broadcaster_contract-SIPABroadcaster.json" with { type: "json" }

export const isContractArtifact = (obj: any): obj is ContractArtifact => {
  return obj && typeof obj === "object" && "functions" in obj && "name" in obj
}

/**
 * Register a contract class + instance in PXE across both PXE generations:
 * the v5 PXE takes the bare instance after a separate registerContractClass,
 * the v4 PXE takes one { instance, artifact } call. Duck-typed (retry, then
 * rethrow the original error) rather than generation-flagged so it keeps
 * working across a runtime cutover flip.
 */
export const registerContractInPXE = async (
  // Loose shape: the two PXE generations disagree on registerContract's arg.
  pxe: {
    registerContractClass(artifact: ContractArtifact): Promise<unknown>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    registerContract(contract: any): Promise<unknown>
  },
  instance: unknown,
  artifact: ContractArtifact,
): Promise<void> => {
  await pxe.registerContractClass(artifact)
  try {
    await pxe.registerContract(instance)
  } catch (err) {
    try {
      await pxe.registerContract({ instance, artifact })
    } catch {
      throw err
    }
  }
}

export const getHardcodedArtifact = async (
  contract: ContractName,
  options?: ContractServiceOptions,
) => {
  // Generation seam: the static table below is this branch's compilation; a
  // dual-stack app injects the canonical generation's artifact instead.
  const override = options?.resolveGenerationArtifact?.(contract)
  if (override) {
    return loadContractArtifact(override as NoirCompiledContract)
  }

  let artifactJson = null

  if (contract === DEFAULT_CONTRACTS.oidcKeyRegistry) {
    artifactJson = OidcKeyRegistryContractArtifactJson
  }
  if (contract === DEFAULT_CONTRACTS.identityRegistry) {
    artifactJson = IdentityRegistryContractArtifactJson
  }
  if (contract === DEFAULT_CONTRACTS.sponsorFPC) {
    artifactJson = SponsorFPCContractArtifactJson
  }
  if (contract === DEFAULT_CONTRACTS.assertedToken) {
    artifactJson = AssertedTokenContractArtifactJson
  }
  if (contract === DEFAULT_CONTRACTS.obsidionAccountAlpha) {
    artifactJson = ObsidionAccountAlphaArtifactJson
  }
  if (contract === DEFAULT_CONTRACTS.obsidionAccountAlphaTest) {
    artifactJson = ObsidionAccountAlphaTestArtifactJson
  }
  if (contract === DEFAULT_CONTRACTS.paylinkDirect) {
    artifactJson = PaylinkDirectContractArtifactJson
  }
  if (contract === DEFAULT_CONTRACTS.paylinkEmail) {
    artifactJson = PaylinkEmailContractArtifactJson
  }
  if (contract === DEFAULT_CONTRACTS.paylinkTwitter) {
    artifactJson = PaylinkTwitterContractArtifactJson
  }
  if (contract === DEFAULT_CONTRACTS.paylinkZKPName) {
    artifactJson = PaylinkZKPNameContractArtifactJson
  }
  if (contract === DEFAULT_CONTRACTS.obsidionFPC) {
    artifactJson = ObsidionFPCContractArtifactJson
  }
  if (contract === DEFAULT_CONTRACTS.passwordFPC) {
    artifactJson = PasswordFPCContractArtifactJson
  }
  if (!artifactJson) {
    // Without this, loadContractArtifact(null) dies far away with an opaque
    // "Cannot read properties of null (reading 'name')" — name the contract
    // instead. (Historic trap: "USDC" stopped being a ContractName when the
    // legacy token identity was removed; the token artifact is assertedToken.)
    throw new Error(
      `No hardcoded artifact for contract "${contract}" — is it a valid ContractName?`,
    )
  }
  return loadContractArtifact(artifactJson as unknown as NoirCompiledContract)
}

/**
 * Loads the simulated stub artifact for `ObsidionAccountAlpha`. Cached
 * once per process. The wallet uses this during kernelless simulation
 * to install a `currentContractClassId` override on the user's account
 * via `SimulationOverrides`.
 *
 * Intentionally NOT routed through `DEFAULT_CONTRACTS` / `ContractService`:
 * the stub has no on-chain address and is never deployed -- it only
 * exists in PXE's class registry to satisfy the override dispatch path.
 */
let _cachedSimulatedAlphaAccountArtifact: ContractArtifact | null = null

export const getSimulatedAlphaAccountArtifact = (): ContractArtifact => {
  if (!_cachedSimulatedAlphaAccountArtifact) {
    _cachedSimulatedAlphaAccountArtifact = loadContractArtifact(
      ObsidionAccountAlphaSimulatedArtifactJson as unknown as NoirCompiledContract,
    )
  }
  return _cachedSimulatedAlphaAccountArtifact
}

/**
 * Loads the vendored oxide SIPABroadcaster artifact (the SIPA note Publisher).
 * Cached once per process.
 *
 * Intentionally NOT routed through `DEFAULT_CONTRACTS` / `ContractService`:
 * the broadcaster is oxide-deployed at the env-tuple's `l2SipaBroadcaster`
 * address — never obsidion-deployed, never in the address registry. The PXE
 * registers it (instance from the node + this artifact) so it can decode the
 * resolver's broadcast SIPA notes.
 */
let _cachedSipaBroadcasterArtifact: ContractArtifact | null = null

export const getSipaBroadcasterArtifact = (): ContractArtifact => {
  if (!_cachedSipaBroadcasterArtifact) {
    _cachedSipaBroadcasterArtifact = loadContractArtifact(
      SIPABroadcasterContractArtifactJson as unknown as NoirCompiledContract,
    )
  }
  return _cachedSipaBroadcasterArtifact
}
