/**
 * Deriving the ClaimFPC beneficiary — the counterfactual address oxide's FPCFunder deposits to.
 *
 * Address = f(class id, salt, password hash) off a zero deployer, so the artifact, oxide's salt and
 * `CLAIM_FPC_PASSWORD` fix it before any chain state exists. Every path that touches ClaimFPC
 * derives it through here and refuses anything off the pin, and `--dryRun` prints it, so the
 * derivation has one home rather than one per caller.
 */
import { dirname, resolve as resolvePath } from "path"
import { Fr } from "@aztec/aztec.js/fields"
import type { ContractArtifact } from "@aztec/stdlib/abi"
import type { ContractInstanceWithAddress } from "@aztec/stdlib/contract"
import {
  DEFAULT_CONTRACTS,
  claimFpcPasswordHash,
  getClaimFpcInstance,
  getHardcodedArtifact,
} from "@obsidion/sdk"
import { Network, SANDBOX_CLAIM_FPC_PASSWORD } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { resolveClaimFpcPin, type ClaimFpcPin } from "./claimFpcPin.js"
import { loadOxideTupleForDeploy } from "./oxideEnv.js"
import { DEFAULT_REGISTRY_PATH } from "./registryRecord.js"
import { assertFpcPassword } from "./secrets/assertFpcPassword.js"

export interface ClaimFpcCounterfactual {
  pin: ClaimFpcPin
  salt: Fr
  passwordHash: Fr
  instance: ContractInstanceWithAddress
}

/** Sandbox carries no SSM secrets, so the fixed password is fine there; every other network must
 * supply one — the password is welded into the address, so a placeholder would be permanent. */
export function resolveClaimFpcPassword(network: Network): string {
  return network === Network.SANDBOX && !process.env.CLAIM_FPC_PASSWORD
    ? SANDBOX_CLAIM_FPC_PASSWORD
    : assertFpcPassword(process.env.CLAIM_FPC_PASSWORD, "CLAIM_FPC_PASSWORD")
}

/**
 * The counterfactual at the pin's salt, refusing anything that does not land on the pinned address:
 * a divergence means the artifact or the password drifted from what oxide seeded, and deploying
 * there would fund nothing.
 */
export async function resolveClaimFpcCounterfactual(args: {
  network: Network
  tuple: Pick<OxideEnvTuple, "fpcBeneficiary" | "fpcBeneficiarySalt">
  artifact: ContractArtifact
  password: string
}): Promise<ClaimFpcCounterfactual> {
  const { network, tuple, artifact, password } = args
  const pin = resolveClaimFpcPin(network, tuple)
  const salt = Fr.fromHexString(pin.salt)
  const passwordHash = await claimFpcPasswordHash(password)
  const instance = await getClaimFpcInstance(artifact, passwordHash, salt)
  if (instance.address.toString() !== pin.address) {
    throw new Error(
      `ClaimFPC counterfactual ${instance.address.toString()} diverges from the ${network} ` +
        `address ${pin.address} (${pin.source}, salt ${pin.salt})`,
    )
  }
  return { pin, salt, passwordHash, instance }
}

export interface ClaimFpcBeneficiaryPreview {
  address: string
  classId: string
  salt: string
  source: ClaimFpcPin["source"]
  manifestUrl: string
  oxideStack: string
}

/**
 * What `--dryRun` prints: the beneficiary a real run would deploy to, derived from the same inputs
 * — local claim_fpc artifact, `CLAIM_FPC_PASSWORD`, oxide's salt. Read-only, but not free of I/O:
 * it reads the artifact and GETs the oxide manifest, and throws if either is missing or diverges.
 */
export async function previewClaimFpcBeneficiary(options: {
  network: Network
  registryPath?: string
}): Promise<ClaimFpcBeneficiaryPreview> {
  const { network } = options
  const registryDir = dirname(options.registryPath ?? DEFAULT_REGISTRY_PATH)
  const { tuple, manifestUrl, stack } = await loadOxideTupleForDeploy(
    network,
    resolvePath(registryDir, "sandbox.json"),
  )
  const { pin, instance } = await resolveClaimFpcCounterfactual({
    network,
    tuple,
    artifact: await getHardcodedArtifact(DEFAULT_CONTRACTS.claimFpc),
    password: resolveClaimFpcPassword(network),
  })
  return {
    address: instance.address.toString(),
    classId: instance.currentContractClassId.toString(),
    salt: pin.salt,
    source: pin.source,
    manifestUrl,
    oxideStack: stack,
  }
}
