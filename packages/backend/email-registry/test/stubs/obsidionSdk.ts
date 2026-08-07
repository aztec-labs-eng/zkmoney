// Test stand-in for @obsidion/sdk (aliased in vitest.config.ts) — the sdk dist isn't built in
// the email-registry CI job. Exposes just the names the services under test import.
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
