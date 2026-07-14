export * from "../../../../core/src/constants/index"
export * from "../../../../core/src/types/index"

function unsupportedContractsExport(name: string): never {
  throw new Error(
    `@obsidion/contracts test shim does not provide ${name}. ` +
      "Mock it in the test or run a build-backed integration suite.",
  )
}

export class ContractService {
  static getInstance(): never {
    return unsupportedContractsExport("ContractService.getInstance")
  }

  static resetInstance(): void {}
}

export class OidcKeyRegistryContract {}
export class IdentityRegistryContract {}
export class ObsidionTokenBridgeContract {}
export class ObsidionTokenContract {}
export class OxideTokenContract {}
export class AssertedTokenContract {}
export class SIPABroadcasterContract {}

export function getSipaBroadcasterArtifact(): never {
  return unsupportedContractsExport("getSipaBroadcasterArtifact")
}

export type TransferEvent = unknown
