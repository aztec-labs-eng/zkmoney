/** What the registration rail's sessions, retries and gate witnesses need from the wallet's keys. */
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { WalletError } from "@obsidion/core/errors"
import { toBytes, toHex, type Hex, type PublicClient } from "viem"
import type { PrivateKeyAccount } from "viem/accounts"
import {
  AccountServiceClient,
  composeWireNameHash,
  createOxideL1Reader,
  createRegistrationSipaDeriver,
  deriveBootstrapKey,
  metadataMigrationBinding,
  pubkeyToR1KeyArg,
  readRegistrationSchedule,
  resolveBeneficiary,
  type AccountRecord,
  type BootstrapKeyProvider,
  type OxideRegistrationSessionDeps,
  type OxideRegistrationStage,
  type OxideSignDeps,
  type RegistrationStore,
  type SipaDeposits,
  type Turn,
} from "@obsidion/front-core"
import { SANDBOX_REGISTRATION_BENEFICIARY_ID } from "@obsidion/core/constants"
import type { NameClaimResponse } from "@obsidion/core/types"
import type { NameClaimWitness, OxideAccountBinding } from "@obsidion/sdk"
import type { WebWalletConfig } from "../../config/env"
import { requireTupleField } from "@obsidion/front-core"
import { l1PublicClient } from "../../config/oxideTuple"
import type { PageFacts } from "../../session/pageChain"
import { oxideAccountPasskey } from "../../platform/auth/oxideAccountPasskey"
import type { OnboardingKeys } from "../../session/account"
import type { SignupStash } from "./signupStash"
import { makeRegistrationDepositSeeder, seededRegistrationSalt } from "./registrationDepositSeed"

function bigintTo32(value: bigint): Uint8Array {
  return toBytes(toHex(value, { size: 32 }))
}

/**
 * What both ClaimFPC gates rest on: the name the L1 side commits to, the bootstrap key that
 * CREATE2-derives the OxideAccount holding it, and that key's signature over this L2 address. The
 * signature never leaves the device, and every part re-derives from the master secret.
 */
export async function buildOxideAccountBinding(
  keys: Pick<OnboardingKeys, "account" | "secretKey">,
  nameHash: Hex,
): Promise<OxideAccountBinding> {
  return metadataMigrationBinding(
    keys.secretKey,
    keys.account.getAddress().toString() as Hex,
    nameHash,
  )
}

/**
 * The NameClaim gate's eligibility witness: the binding above plus the REAL NameClaim the domain
 * owner signed.
 *
 * `nameHash` is what the signature actually covers, so a recovered claim passes the value from the
 * Registry's `NameClaimed` log rather than recomposing it — recovery then needs no plaintext tag,
 * and a stale `handle` can't silently produce a node the signature doesn't match.
 */
export async function buildClaimSubscribeWitness(
  handle: string,
  keys: Pick<OnboardingKeys, "account" | "secretKey">,
  claim: Pick<NameClaimResponse, "signature" | "nonce" | "deadline">,
  { chain }: PageFacts,
  nameHash?: Hex,
): Promise<NameClaimWitness> {
  const tuple = await chain.oxideTuple.read()
  const ensDomain = requireTupleField(tuple, "ensDomain")
  const node = nameHash ?? composeWireNameHash(handle, ensDomain)
  return {
    ...(await buildOxideAccountBinding(keys, node)),
    nonce: bigintTo32(BigInt(claim.nonce)),
    deadline: bigintTo32(BigInt(claim.deadline)),
    claimSig: toBytes(claim.signature).slice(0, 64),
  }
}
