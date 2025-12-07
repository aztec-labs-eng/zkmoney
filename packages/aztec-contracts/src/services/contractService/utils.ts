import { ContractArtifact } from "@aztec/stdlib/abi"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { ArtifactOptions, ContractName } from "./types.js"
import { DEFAULT_CONTRACTS } from "./constants.js"

export const isContractArtifact = (obj: any): obj is ContractArtifact => {
  return obj && typeof obj === "object" && "functions" in obj && "name" in obj
}

export const getHardcodedArtifact = async (contract: ContractName, options?: ArtifactOptions) => {
  const dirPath = options?.dirPath || "../../../src/artifacts/target"
  let artifactJson = null

  if (contract === DEFAULT_CONTRACTS.obsidionAccount) {
    artifactJson = await dynamicImport(`${dirPath}/account/obsidion_account-ObsidionAccount.json`)
  }
  if (contract === DEFAULT_CONTRACTS.obsidionDeployerFPC) {
    console.log("loading obsidion deployer fpc artifact")
    artifactJson = await dynamicImport(
      `${dirPath}/obsidion_deployer_fpc/obsidion_deployer_fpc-ObsidionDeployerFPC.json`,
    )
  }
  if (contract === DEFAULT_CONTRACTS.webauthnModule) {
    artifactJson = await dynamicImport(
      `${dirPath}/webauthn/webauthn_authenticator-WebauthnModule.json`,
    )
  }
  if (contract === DEFAULT_CONTRACTS.devModule) {
    artifactJson = await dynamicImport(`${dirPath}/dev/dev_authenticator-DevModule.json`)
  }
  if (contract === DEFAULT_CONTRACTS.ecdsaR256Module) {
    artifactJson = await dynamicImport(
      `${dirPath}/ecdsa-r256/ecdsa_r256_authenticator-EcdsaR256Module.json`,
    )
  }
  if (contract === DEFAULT_CONTRACTS.emailRegistry) {
    artifactJson = await dynamicImport(
      `${dirPath}/email_registry/email_registry-EmailRegistry.json`,
    )
  }
  if (contract === DEFAULT_CONTRACTS.identityRegistry) {
    artifactJson = await dynamicImport(
      `${dirPath}/identity_registry/identity_registry-IdentityRegistry.json`,
    )
  }
  if (
    contract === DEFAULT_CONTRACTS.USDC ||
    contract === DEFAULT_CONTRACTS.DAI ||
    contract === DEFAULT_CONTRACTS.WETH
  ) {
    if (options?.useLocalArtifactForToken) {
      console.log("using local artifact for token")
      artifactJson = await dynamicImport(`${dirPath}/wonderland_token/token_contract-Token.json`)
    } else {
      return (await import(`@defi-wonderland/aztec-standards/current/artifacts/Token.js`))
        .TokenContractArtifact as ContractArtifact
    }
  }
  if (contract === DEFAULT_CONTRACTS.tokenDripper) {
    if (options?.useLocalArtifactForToken) {
      artifactJson = await dynamicImport(`${dirPath}/dripper/dripper-Dripper.json`)
    } else {
      return (await import(`@defi-wonderland/aztec-standards/current/artifacts/Dripper.js`))
        .DripperContractArtifact as ContractArtifact
    }
  }
  if (contract === DEFAULT_CONTRACTS.accountEscrow) {
    artifactJson = await dynamicImport(
      `${dirPath}/account_escrow/account_escrow-AccountEscrow.json`,
    )
  }

  return loadContractArtifact(artifactJson as NoirCompiledContract)
}

const dynamicImport = async (path: string) => {
  // return await import(/* @vite-ignore */ path)
  // return await import(path)
  return {} as NoirCompiledContract
}
