import { DeployOptions } from "@aztec/aztec.js/contracts"
import { EcdsaK256AuthenticatorService } from "../../src"

export async function deployEcdsaAuthenticatorContract(
  ecdsaK256Service: EcdsaK256AuthenticatorService,
  deployOptions: DeployOptions,
) {
  const contract = await ecdsaK256Service.deployModule(deployOptions)
  if (!contract) {
    throw new Error("Failed to deploy ECDSA K256 module")
  }
  return contract
}

export async function createAuthenticator(ecdsaK256Service: EcdsaK256AuthenticatorService) {
  const authenticator = await ecdsaK256Service.createAuthenticator("0", "")
  if (!authenticator) {
    throw new Error("Failed to create authenticator")
  }
  return authenticator
}
