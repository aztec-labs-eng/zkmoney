import type { SpendMetadataResolver } from "../../oxide/index.js"

/**
 * Validate that the caller supplied a `resolveSpendMetadata` resolver on the
 * options bag. Throws a uniform error referencing the call-site label and the
 * two production-grade resolver factories (`accountManager.makeSpendMetadataResolver()`
 * for ObsidionAccount; `buildSpendMetadata`-backed for Schnorr fixtures).
 *
 * Used by every public method that ultimately dispatches through
 * `buildTeeOperation` with nullifying operations (transfer, withdraw,
 * paylink deposit). The TEE pipeline needs a resolver to hydrate nullified
 * notes into the spend metadata the signer attests over — calling
 * `buildTeeOperation` without one would throw deep inside the helper at a
 * less actionable point.
 *
 * NOTE: this file is a temporary home; in U8 the helper migrates to
 * `services/teeOperation.ts` alongside `buildTeeOperation` so the
 * TEE-dispatch primitives stay co-located. The intermediate placement
 * here keeps Commit B independently buildable without modifying
 * ServiceBase.ts twice (once to add the helper, once to remove it).
 */
export function requireSpendMetadataResolver(
  options: { resolveSpendMetadata?: SpendMetadataResolver },
  callerLabel: string,
): SpendMetadataResolver {
  const resolver = options.resolveSpendMetadata
  if (!resolver) {
    throw new Error(
      `[${callerLabel}] \`resolveSpendMetadata\` is required: the TEE dispatch helper needs a resolver to hydrate nullified notes for signing. Pass \`accountManager.makeSpendMetadataResolver()\` (ObsidionAccount) or \`buildSpendMetadata\`-backed resolver (Schnorr fixtures).`,
    )
  }
  return resolver
}
