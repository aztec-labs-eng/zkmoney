// Test stand-in for @obsidion/sdk (aliased in vitest.config.ts) — the sdk dist isn't built in
// the email-registry CI job. Exposes just the names the services under test import.
export const GOOGLE_OIDC_ISSUER = "https://accounts.google.com"
export const APPLE_OIDC_ISSUER = "https://appleid.apple.com"
export const SUPPORTED_OIDC_ISSUERS = [GOOGLE_OIDC_ISSUER, APPLE_OIDC_ISSUER] as const
export class PublicKeyRegistry {
  async getPublicKeysByIssuer(_issuer: string): Promise<{ jwk_id?: string }[]> {
    throw new Error("stub — mock in the test")
  }
}
export class ServiceContractBase {}
export class ContractService {}
export class OidcKeyRegistryContract {}
export const DEFAULT_CONTRACTS = { oidcKeyRegistry: "OidcKeyRegistry" }
export const processAud = (): string => "0x0"
export const processIssuer = (): string => "0x0"
