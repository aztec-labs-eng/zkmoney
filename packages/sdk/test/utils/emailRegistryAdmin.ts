/**
 * Test utility for email registry admin operations (deploy, add JWKs/AUDs).
 * Uses direct contract calls — no OidcKeyRegistryServer import needed.
 */
import { Contract, BatchCall } from "@aztec/aztec.js/contracts"
import type { Account } from "@aztec/aztec.js/account"
import type { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest"
import {
  ContractService,
  DEFAULT_CONTRACTS,
  EmailRegistryContract,
  processAud,
  PublicKeyRegistry,
} from "../../src"

const MAX_CALLS_PER_BATCH = 4

export async function deployAndSetupEmailRegistry(
  wallet: ObsidionWalletTest,
  deployer: Account,
  auds: string[],
  contractService: ContractService,
): Promise<EmailRegistryContract> {
  const artifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.emailRegistry)
  const sendOptions = await wallet.getDefaultSendOptions(deployer.getAddress())

  // Deploy
  const deployed = await Contract.deploy(wallet, artifact, [deployer.getAddress()]).send(
    sendOptions,
  )
  const contract = deployed.contract as EmailRegistryContract
  await contractService.setContractAddress(DEFAULT_CONTRACTS.emailRegistry, contract.address)

  // Fetch JWKs from (mocked) providers
  const pkr = new PublicKeyRegistry()
  const publicKeys = await pkr.getPublicKeys()
  const jwkIds = publicKeys.filter((k) => k.jwk_id != null).map((k) => BigInt(k.jwk_id!))

  // Batch add AUDs + JWKs
  const calls = [
    ...auds.map((aud) => contract.methods.add_aud(BigInt(processAud(aud)))),
    ...jwkIds.map((id) => contract.methods.add_jwk(id)),
  ]

  for (let i = 0; i < calls.length; i += MAX_CALLS_PER_BATCH) {
    const chunk = calls.slice(i, i + MAX_CALLS_PER_BATCH)
    await new BatchCall(wallet, chunk).send(sendOptions)
  }

  return contract
}

export async function simulateIsValidJwk(
  contract: EmailRegistryContract,
  jwkId: bigint,
  from: Account,
): Promise<boolean> {
  const { result } = await contract.methods
    .is_valid_jwk(jwkId)
    .simulate({ from: from.getAddress() })
  return result
}
