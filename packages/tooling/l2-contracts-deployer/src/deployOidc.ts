import type { PublicKeyRegistry } from "@obsidion/sdk/backend"
import { retryWithBackoff } from "@obsidion/service-runtime/retry"

export async function loadDeploymentJwks(
  registry: Pick<PublicKeyRegistry, "getPublicKeysByIssuer">,
  issuers: readonly string[],
): Promise<Record<string, bigint[]>> {
  return Object.fromEntries(
    await Promise.all(
      issuers.map(async (issuer) => {
        const keys = await retryWithBackoff(() => registry.getPublicKeysByIssuer(issuer), {
          maxAttempts: 3,
          baseDelayMs: 2_000,
          description: `OIDC key discovery for ${issuer}`,
        })
        return [issuer, keys.filter((k) => k.jwk_id != null).map((k) => BigInt(k.jwk_id!))] as const
      }),
    ),
  )
}
