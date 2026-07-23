/**
 * Generation-aware SIPABroadcaster artifact loader.
 *
 * The broadcaster's compiled artifact carries per-function verification keys,
 * and noir emits a different VK size per version (v4 4064 / v5 4576 fields).
 * `pxe.registerContractClass` validates those VKs against the seamed bb
 * (BBRNV4 on a v4-canonical device), so registering a v5 artifact into a v4
 * PXE fails with `mega_vk_as_fields: wrong size expected 4064 got 4576`.
 *
 * The sdk barrel's `getSipaBroadcasterArtifact` bundles only the nightly (v5)
 * artifact. Mirror the appAttest/zkJwt seam: bundle both versions (inert JSON)
 * and select by the canonical generation.
 */

import { loadContractArtifact } from "@aztec/stdlib/abi"
import type { ContractArtifact } from "@aztec/stdlib/abi"
import type { NoirCompiledContract } from "@aztec/stdlib/noir"
import { canonicalGenerationStack } from "@obsidion/front-core"

import broadcasterV5 from "../../../../../contracts/src/artifacts/target/sipa_broadcaster_contract/sipa_broadcaster_contract-SIPABroadcaster.json"
import broadcasterV4 from "../../../../generations/v4/contracts/src/artifacts/target/sipa_broadcaster_contract/sipa_broadcaster_contract-SIPABroadcaster.json"

let _cached: ContractArtifact | null = null

export function getGenerationSipaBroadcasterArtifact(): ContractArtifact {
  if (_cached) return _cached
  const json = canonicalGenerationStack() === "v4" ? broadcasterV4 : broadcasterV5
  _cached = loadContractArtifact(json as unknown as NoirCompiledContract)
  return _cached
}
