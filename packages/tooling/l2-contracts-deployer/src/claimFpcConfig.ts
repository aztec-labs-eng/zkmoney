/**
 * What a deploy's ClaimFPC binds: the contracts of the deployment it serves, the domain owner whose
 * NameClaims it accepts, and the two inputs a target sets.
 *
 * The FPC's address commits to all of it, and the L1 deployer funds that address. Both deployers
 * build the config with the sdk, so an input that differs between them moves the address and stops
 * the deploy at `assertClaimFpcPin`.
 */
import { KMSClient, GetPublicKeyCommand } from "@aws-sdk/client-kms"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { requireNonZeroL1Address, requireNonZeroL2Address } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { ClaimFpcDeployment } from "@obsidion/sdk/claim-fpc"
import type { Address, Hex } from "viem"
import { privateKeyToAccount } from "viem/accounts"

/** The error of a required deploy input that is not set: the immutable config takes no default. */
function missingDeployInput(envVar: string, targetKnob: string): Error {
  return new Error(
    `${envVar} is required and has no default: set ${targetKnob} in targets/<target>.json, ` +
      `which run_contract_deployer.sh passes on, or export ${envVar} for a manual run`,
  )
}

/**
 * The L2 address that the NamePortal's attestations name, which the registration gate accepts.
 * Every ClaimFPC of one rollup takes the same one, so an account that registered against an
 * earlier ClaimFPC subscribes without a new L1 message.
 */
export async function claimFpcNamePortalRecipient(
  raw = process.env.CLAIM_FPC_NAME_PORTAL_RECIPIENT,
): Promise<AztecAddress> {
  if (!raw) {
    throw missingDeployInput("CLAIM_FPC_NAME_PORTAL_RECIPIENT", "claimFpcNamePortalRecipient")
  }
  const recipient = /^0x[0-9a-fA-F]{64}$/.test(raw) ? aztecAddressOrUndefined(raw) : undefined
  if (!recipient || recipient.isZero() || !(await recipient.isValid())) {
    throw new Error(
      `CLAIM_FPC_NAME_PORTAL_RECIPIENT must be a valid, nonzero Aztec address of 32 bytes, ` +
        `got "${raw}"`,
    )
  }
  return recipient
}

/** The address a 32-byte hex names, or undefined when it is not a field element. */
function aztecAddressOrUndefined(hex: string): AztecAddress | undefined {
  try {
    return AztecAddress.fromStringUnsafe(hex)
  } catch {
    return undefined
  }
}

/**
 * The latest NameClaim deadline the migration gate admits, as an L1 timestamp in seconds. It tells
 * the accounts of the previous generation from later ones, so a value in milliseconds would admit
 * every account to the migration rail.
 */
export function claimFpcMigrationClaimDeadline(
  raw = process.env.CLAIM_FPC_MIGRATION_CLAIM_DEADLINE,
): bigint {
  if (!raw) {
    throw missingDeployInput("CLAIM_FPC_MIGRATION_CLAIM_DEADLINE", "claimFpcMigrationClaimDeadline")
  }
  if (!/^[1-9][0-9]*$/.test(raw) || BigInt(raw) >= 1n << 32n) {
    throw new Error(
      `CLAIM_FPC_MIGRATION_CLAIM_DEADLINE must be an L1 timestamp in seconds, got "${raw}"`,
    )
  }
  return BigInt(raw)
}

/** The manifest fields a ClaimFPC binds beside the account factory. */
export type ClaimFpcManifestFields = Pick<
  OxideEnvTuple,
  "registry" | "namePortal" | "registrationSIPAFactory" | "relayLedger"
>

/**
 * The deployment that a ClaimFPC binds. A manifest without one of the fields fails here: the FPC
 * would admit or relay for no one.
 */
export function claimFpcDeployment(inputs: {
  chainId: number
  manifest: ClaimFpcManifestFields
  accountFactory: Address
  /** What the factory's accounts are clones of, as `validateFactoryOnChain` reads it. */
  accountImplementation: Address
  domainOwnerPubKey: Hex
  /** `claimFpcNamePortalRecipient`. */
  namePortalRecipient: AztecAddress
  /** `claimFpcMigrationClaimDeadline`. */
  migrationClaimDeadline: bigint
}): ClaimFpcDeployment {
  const { manifest } = inputs
  const l1Address = (field: "registry" | "namePortal" | "registrationSIPAFactory") =>
    requireNonZeroL1Address(manifest[field], field) as Address
  return {
    chainId: inputs.chainId,
    nameRegistry: l1Address("registry"),
    accountFactory: inputs.accountFactory,
    accountImplementation: inputs.accountImplementation,
    namePortal: l1Address("namePortal"),
    registrationSIPAFactory: l1Address("registrationSIPAFactory"),
    relayLedger: requireNonZeroL2Address(manifest.relayLedger, "relayLedger") as Hex,
    domainOwnerPubKey: inputs.domainOwnerPubKey,
    namePortalRecipient: inputs.namePortalRecipient.toString(),
    migrationClaimDeadline: inputs.migrationClaimDeadline,
  }
}

/**
 * The domain owner's PUBLIC key, in precedence order: an explicit pin, the domainOwner KMS key
 * itself (the tier's key-arn fact — GetPublicKey means the pubkey can never diverge from the key
 * the service signs with), a locally-held private key (sandbox, where the deploy script also owns
 * the signer), then the running account-service. A public key is not a secret — it is recoverable
 * from any signature the owner has produced.
 */
export async function resolveDomainOwnerPubKey(opts: { accountServiceUrl?: string }): Promise<Hex> {
  const pinned = process.env.CLAIM_FPC_DOMAIN_OWNER_PUBKEY
  if (pinned) return pinned as Hex

  const kmsKeyArn = process.env.CLAIM_FPC_DOMAIN_OWNER_KMS_KEY_ARN
  if (kmsKeyArn) return kmsPublicKey(kmsKeyArn)

  const privateKey = process.env.OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY
  if (privateKey) return privateKeyToAccount(privateKey as Hex).publicKey

  if (opts.accountServiceUrl) {
    const response = await fetch(`${opts.accountServiceUrl}/domain/info`)
    if (!response.ok) {
      throw new Error(`account-service /domain/info HTTP ${response.status}`)
    }
    const info = (await response.json()) as { domainOwnerPubKey?: string }
    if (info.domainOwnerPubKey) return info.domainOwnerPubKey as Hex
  }

  throw new Error(
    "cannot resolve the domain owner public key — set CLAIM_FPC_DOMAIN_OWNER_PUBKEY or " +
      "CLAIM_FPC_DOMAIN_OWNER_KMS_KEY_ARN, or point ACCOUNT_SERVICE_URL at an account-service " +
      "whose /domain/info exposes it",
  )
}

/** GetPublicKey → uncompressed 0x04||x||y. An ECC_SECG_P256K1 SPKI ends with the 65-byte point. */
async function kmsPublicKey(keyArn: string): Promise<Hex> {
  const region = process.env.AWS_REGION ?? /^arn:aws:kms:([a-z0-9-]+):/.exec(keyArn)?.[1]
  const resp = await new KMSClient({ region }).send(new GetPublicKeyCommand({ KeyId: keyArn }))
  if (!resp.PublicKey) throw new Error(`KMS GetPublicKey(${keyArn}) returned no PublicKey`)
  if (resp.KeySpec !== "ECC_SECG_P256K1") {
    throw new Error(
      `KMS key ${keyArn} has KeySpec ${resp.KeySpec ?? "unknown"}, expected ECC_SECG_P256K1`,
    )
  }
  const spki = Buffer.from(resp.PublicKey)
  if (spki.length < 65 || spki[spki.length - 65] !== 0x04) {
    throw new Error(`KMS key ${keyArn}: SPKI is not an uncompressed secp256k1 point`)
  }
  return `0x04${spki.subarray(spki.length - 64).toString("hex")}` as Hex
}
