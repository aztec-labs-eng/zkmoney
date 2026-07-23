import type { PaylinkService } from "@obsidion/sdk"

// The canonical generation's PaylinkService constructor. Paylink creation
// DEPLOYS an escrow instance, and contract-instance computation (class id /
// address / init hash) is version-sensitive: the nightly stdlib hashes a v4
// artifact to a class id neither chain accepts ("Unexpected class ID for
// paylinkDirect"). On a v4-canonical device the platform layer registers a
// factory that builds the v4-origin sdk's PaylinkService (sdk-mobile-v4);
// unset (v5 / single-generation) callers construct the live one. Mirrors
// setActiveGenerationNode. Covers every flavor — direct and email hooks both
// construct through this seam.
export interface PaylinkServiceDeps {
  wallet: unknown
  sender: unknown
  tokenService: unknown
  contractService: unknown
  registryAddress?: unknown
}

export type PaylinkServiceFactory = (deps: PaylinkServiceDeps) => Promise<PaylinkService>

let factory: PaylinkServiceFactory | undefined

export function setPaylinkServiceFactory(f: PaylinkServiceFactory | undefined): void {
  factory = f
}

export function getPaylinkServiceFactory(): PaylinkServiceFactory | undefined {
  return factory
}
