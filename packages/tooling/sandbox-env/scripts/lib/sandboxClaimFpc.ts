/**
 * The sandbox's ClaimFPC. Its address commits to a config that names contracts of the deployment, so an oxide deploy
 * derives the address once those exist, its funders pay it, and the contracts deploy places the FPC there.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { getContractClassFromArtifact } from "@aztec-labs/stdlib/contract"
import { getHardcodedArtifact } from "@obsidion/contracts"
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import {
  FPCFunderFeePoolAbi,
  OxideAccountFactoryAbi,
  RelayFunderFeePoolAbi,
} from "@obsidion/l1-contracts/artifacts.js"
import { planClaimFpc } from "@obsidion/sdk/claim-fpc"
import type { Address, Hex, PublicClient } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { claimFpcInputs } from "../deployContracts.js"
import type { OxideSandboxOutputs } from "../sandboxManifest.js"

/** Every sandbox ClaimFPC has it: the contracts in the config tell two deployments' FPCs apart. */
const SALT = "0x0000000000000000000000000000000000000000636c61696d5f6670635f7633"

const claimFpcArtifact = () => getHardcodedArtifact(DEFAULT_CONTRACTS.claimFpc)

/** The ClaimFPC seed run_local_root takes. The holder of `domainOwnerKey` signs the NameClaims. */
export async function sandboxClaimFpcSeed(domainOwnerKey: Hex) {
  const inputs = claimFpcInputs()
  return {
    classId: (await getContractClassFromArtifact(await claimFpcArtifact())).id.toString(),
    salt: SALT,
    domainOwnerPubKey: privateKeyToAccount(domainOwnerKey).publicKey,
    namePortalRecipient: inputs.CLAIM_FPC_NAME_PORTAL_RECIPIENT,
    migrationClaimDeadline: inputs.CLAIM_FPC_MIGRATION_CLAIM_DEADLINE,
  }
}

/** The ClaimFPC of a deployment that no root deployed. */
export async function sandboxClaimFpcPin(
  l1: PublicClient,
  domainOwnerKey: Hex,
  deployment: Pick<
    OxideSandboxOutputs,
    "registry" | "accountFactory" | "registrationSIPAFactory"
  > & {
    namePortal: string
    relayLedger: string
  },
): Promise<Pick<OxideSandboxOutputs, "fpcBeneficiary" | "fpcBeneficiarySalt">> {
  const seed = await sandboxClaimFpcSeed(domainOwnerKey)
  const accountFactory = deployment.accountFactory as Address
  const { instance } = await planClaimFpc(
    await claimFpcArtifact(),
    {
      chainId: await l1.getChainId(),
      nameRegistry: deployment.registry as Address,
      accountFactory,
      accountImplementation: await l1.readContract({
        address: accountFactory,
        abi: OxideAccountFactoryAbi,
        functionName: "implementation",
      }),
      namePortal: deployment.namePortal as Address,
      registrationSIPAFactory: deployment.registrationSIPAFactory as Address,
      relayLedger: deployment.relayLedger as Hex,
      domainOwnerPubKey: seed.domainOwnerPubKey,
      namePortalRecipient: seed.namePortalRecipient as Hex,
      migrationClaimDeadline: BigInt(seed.migrationClaimDeadline),
    },
    Fr.fromHexString(seed.salt),
  )
  return { fpcBeneficiary: instance.address.toString(), fpcBeneficiarySalt: seed.salt }
}

/** Throws unless both funders pay `fpc`. Funders of an earlier run pay the ClaimFPC of that run. */
export async function assertFundersPay(
  l1: Pick<PublicClient, "readContract">,
  fpc: string,
  funders: { fpcFunderFeePool: string; relayFunder: string },
): Promise<void> {
  const paid = {
    fpcFunderFeePool: await l1.readContract({
      address: funders.fpcFunderFeePool as Address,
      abi: FPCFunderFeePoolAbi,
      functionName: "L2_BENEFICIARY",
    }),
    relayFunder: await l1.readContract({
      address: funders.relayFunder as Address,
      abi: RelayFunderFeePoolAbi,
      functionName: "APP",
    }),
  }
  for (const [funder, beneficiary] of Object.entries(paid)) {
    if (BigInt(beneficiary) !== BigInt(fpc)) {
      throw new Error(`the supplied ${funder} pays ${beneficiary}, not the ClaimFPC ${fpc}`)
    }
  }
}
