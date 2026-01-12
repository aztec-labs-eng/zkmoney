import { Result, ok, err } from "neverthrow"
import {
  AppError,
  ContractInfo,
  ContractInfoWithName,
  ContractRegistry,
  ContractVersion,
  Network,
  UpgradeableContract,
  UpgradeableContractWithName,
  VerifyArtifactResult,
} from "./types.js"
import { readFileSync } from "fs"
import { join, dirname } from "path"
import { fileURLToPath } from "url"

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)

/**
 * Load and parse the contract registry from deployed-contracts2.json
 * @returns Result with the contract registry or error message
 */
export function loadContractRegistry(): Result<ContractRegistry, AppError> {
  try {
    const filePath = join(__dirname, "..", "deployed-contracts2.json")
    const fileContent = readFileSync(filePath, "utf8")
    const registry = JSON.parse(fileContent) as ContractRegistry
    return ok(registry)
  } catch (error) {
    const message =
      error instanceof Error
        ? `Failed to load contract registry: ${error.message || "Unknown error"}`
        : "Failed to load contract registry: Unknown error"
    return err({
      message,
      code: "FILE_ERROR",
      statusCode: 500,
    })
  }
}

/**
 * Validate that a contract exists in the registry
 * @param registry The contract registry
 * @param contractName The name of the contract to validate
 * @returns Result with the contract or error
 */
export function validateContractExists(
  registry: ContractRegistry,
  contractName: string,
): Result<UpgradeableContractWithName, AppError> {
  if (!(contractName in registry)) {
    return err({
      message: `Contract '${contractName}' not found in registry. Available contracts: ${Object.keys(
        registry,
      ).join(", ")}`,
      code: "NOT_FOUND",
      statusCode: 404,
    })
  }

  return ok({
    contract: registry[contractName as keyof ContractRegistry],
    contractName: contractName as keyof ContractRegistry,
  })
}

/**
 * Get the active version of a contract at a specific timestamp
 * @param contract The upgradeable contract
 * @param atTimestamp Unix timestamp to check (defaults to current time)
 * @returns Result with the active contract version or error
 */
export function getActiveVersion(
  contract: UpgradeableContract,
  atTimestamp: number = Math.floor(Date.now() / 1000),
): Result<ContractVersion, AppError> {
  // Find the version that's effective at the given timestamp
  const activeVersions = contract.versions
    .filter((v) => v.effectiveAt <= atTimestamp)
    .sort((a, b) => b.effectiveAt - a.effectiveAt)

  return activeVersions[0]
    ? ok(activeVersions[0])
    : err({
        message: `No active version found for contract at timestamp ${atTimestamp}`,
        code: "NO_ACTIVE_VERSION",
        statusCode: 404,
      })
}

/**
 * Get contract information (address + artifact) for a specific contract at a given time
 * @param registry The contract registry
 * @param contractName The name of the contract
 * @param network The network to get the address for
 * @param atTimestamp Unix timestamp to check (defaults to current time)
 * @returns Result with contract address, artifact hash, and version, or error
 */
export function getContractInfo(
  registry: ContractRegistry,
  contractName: keyof ContractRegistry,
  network: Network,
  atTimestamp?: number,
): Result<ContractInfoWithName, AppError> {
  const contract = registry[contractName]

  if (!contract) {
    return err({
      message: `Contract "${String(contractName)}" not found in registry`,
      code: "NOT_FOUND",
      statusCode: 404,
    })
  }

  return getActiveVersion(contract, atTimestamp)
    .andThen((activeVersion) => {
      const address = contract.address[network]

      if (!address) {
        return err({
          message: `No address found for contract "${String(
            contractName,
          )}" on network "${network}"`,
          code: "NOT_FOUND" as const,
          statusCode: 404 as const,
        })
      }

      return ok({
        contractName,
        address,
        artifactHash: activeVersion.artifactHash,
        version: activeVersion.version,
      })
    })
    .mapErr(
      (error): AppError => ({
        message: `Failed to get contract info for "${String(contractName)}": ${error.message}`,
        code: error.code,
        statusCode: error.statusCode,
      }),
    )
}

/**
 * Get all contract information for a specific network at a given time
 * @param registry The contract registry
 * @param network The network to get addresses for
 * @param atTimestamp Unix timestamp to check (defaults to current time)
 * @returns Result with object mapping contract names to their info, does not error if a contract is not found
 */
export function getAllContractInfo(
  registry: ContractRegistry,
  network: Network,
  atTimestamp?: number,
): Result<Record<keyof ContractRegistry, ContractInfo>, AppError> {
  const result = {} as Record<keyof ContractRegistry, ContractInfo>

  for (const contractName of Object.keys(registry) as Array<keyof ContractRegistry>) {
    const infoResult = getContractInfo(registry, contractName, network, atTimestamp)

    if (infoResult.isOk()) {
      result[contractName] = infoResult.value
    }
  }
  return ok(result)
}

/**
 * Verify if a client's cached artifact is up-to-date
 * @param contract The upgradeable contract
 * @param clientVersion The version the client has cached
 * @param atTimestamp Unix timestamp to check (defaults to current time)
 * @returns Result with verification information or error
 */
export function verifyArtifact(
  contract: UpgradeableContract,
  clientVersion: string,
  atTimestamp: number = Math.floor(Date.now() / 1000),
): Result<VerifyArtifactResult, AppError> {
  return getActiveVersion(contract, atTimestamp)
    .map((activeVersion) => {
      const upToDate = activeVersion.version === clientVersion

      if (upToDate) {
        return { upToDate: true }
      }

      // Client is outdated, provide the latest version info
      return {
        upToDate: false,
        currentVersion: activeVersion.version,
        currentArtifactHash: activeVersion.artifactHash,
        latestVersion: activeVersion.version,
        latestArtifactHash: activeVersion.artifactHash,
      }
    })
    .mapErr(
      (error): AppError => ({
        message: `Cannot verify artifact: ${error.message}`,
        code: error.code,
        statusCode: error.statusCode,
      }),
    )
}
