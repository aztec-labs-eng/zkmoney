/** What the registration rail's sessions, retries and gate witnesses need from the wallet's keys. */
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { WalletError } from "@obsidion/core/errors"
import { toBytes, toHex, type Hex, type PublicClient } from "viem"
import type { PrivateKeyAccount } from "viem/accounts"
import { AccountServiceClient, type BootstrapKeyProvider } from "../../oxide/accountServiceClient"
import { composeWireNameHash } from "../../core/services/wireDomain"
import {
  createOxideL1Reader,
  createRegistrationSipaDeriver,
} from "../../oxide/oxideRegistrationDeps"
import { deriveBootstrapKey } from "../../oxide/oxideAccountKeys"
import { metadataMigrationBinding } from "../../oxide/metadataMigrationBinding"
import { pubkeyToR1KeyArg } from "../../oxide/oxideWebAuthn"
import type { AccountRecord } from "../account/account"
import type {
  OxideRegistrationSessionDeps,
  OxideRegistrationStage,
  OxideSignDeps,
} from "../../oxide/oxideRegistration"
import type { RegistrationStore } from "./registrations"
import type { SipaDeposits } from "../deposits/sipaDeposits"
import type { Turn } from "../store/turns"
import type { ReadonlyStore } from "../store/store"
import type { Page } from "../page/page"
import type { SignupStash } from "./signupStash"
import { makeRegistrationDepositSeeder, seededRegistrationSalt } from "./registrationDepositSeed"
import { readRegistrationSchedule } from "./registrationTerms"
import type { OnboardingKeys } from "./onboardingKeys"
import {
  requireTupleField,
  type RegistrationConfig,
  type RegistrationPage,
} from "./registrationFacts"
import type { NameClaimResponse } from "@obsidion/core/types"
import type { NameClaimWitness, OxideAccountBinding, PasskeyFacts } from "@obsidion/sdk"
import type { R1PublicKeyArg } from "@obsidion/l1-contracts/account.js"
import { oxideAccountPasskey } from "../../oxide/oxideAccountPasskey"

function bigintTo32(value: bigint): Uint8Array {
  return toBytes(toHex(value, { size: 32 }))
}

/** Account-service request auth signed by the bootstrap key itself. */
export function bootstrapKeyProvider(bootstrap: PrivateKeyAccount): BootstrapKeyProvider {
  return {
    subject: bootstrap.address.toLowerCase(),
    signClientDataHash: (hash) =>
      bootstrap.sign({ hash: `0x${Buffer.from(hash).toString("hex")}` as Hex }),
  }
}

/**
 * The bootstrap-key request-auth provider for `/domain/sign` (front-core `BootstrapKeyProvider`,
 * PR #1174): the wallet's own bootstrap key signs the request's `clientDataHash` directly.
 */
function bootstrapProviderFor(masterSecret: OnboardingKeys["secretKey"]): BootstrapKeyProvider {
  return bootstrapKeyProvider(deriveBootstrapKey(masterSecret))
}

export function accountServiceFor(
  config: Pick<RegistrationConfig, "accountServiceUrl" | "accountServiceTestMode">,
  keys: Pick<OnboardingKeys, "secretKey">,
  now: () => number,
  grantToken?: string,
): AccountServiceClient {
  // The bootstrap key names the subject in test mode too, so the sandbox binds claims (and earned
  // entitlements) to the same subject production does.
  return new AccountServiceClient(config.accountServiceUrl, {
    testMode: config.accountServiceTestMode,
    // Sandbox testMode skips the HTTP gate; the bootstrap subject still names the ticket owner
    // and the NameClaim's keyId, so the ticket's entitlement prices the claim.
    bootstrapProvider: bootstrapProviderFor(keys.secretKey),
    grantToken,
    now,
  })
}

/** The account's passkey credential id, or a loud failure — registration installs the r1 key
 *  through the sweep and cannot without it. */
async function requireCredentialId(account: AccountOf): Promise<string> {
  const credentialId = (await account?.get())?.signKeyConfig.webauthnData.credentialId
  if (!credentialId) {
    throw new WalletError(
      "account.noPasskeyCredential",
      "the signed-in account has no passkey credential",
    )
  }
  return credentialId
}

/** The session's account record; a visitor's session has none. */
type AccountOf = Pick<AccountRecord, "get"> | null

/** What deriving this wallet's registration address needs; the session and recovery share it. */
export async function registrationAddressDeps(
  handle: string,
  secretKey: Fr,
  l2Address: Hex,
  page: Pick<RegistrationPage, "config" | "chain"> & Pick<Page, "now">,
  networkId: string,
  deposits: Pick<SipaDeposits, "apply">,
  l1Client?: PublicClient,
  grantToken?: string,
) {
  const { tuple, env, publicClient: envClient } = await page.chain.oxideEnv.read()
  const publicClient = l1Client ?? envClient
  return {
    tag: handle,
    env,
    masterSecret: secretKey,
    l2Address,
    now: page.now,
    accountService: accountServiceFor(page.config, { secretKey }, page.now, grantToken),
    // Read live at derivation: the committed fee must be exactly what the controller checks at
    // sweep, and signed terms (when the claim carries them) take precedence over this schedule.
    scheduleFee: () => readRegistrationSchedule(page).then((schedule) => schedule.fee),
    l1: createOxideL1Reader(publicClient),
    deriveRegistrationSipa: createRegistrationSipaDeriver({
      publicClient,
      env,
      tuple,
    }),
    seedSipaDeposit: makeRegistrationDepositSeeder(deposits, {
      feeToken: env.feeToken,
      l1ChainId: env.l1ChainId,
      networkId,
      now: page.now,
    }),
  }
}

/** Where the device's record of the passkey holding `key` says it lives, as its creation reported. */
function devicePasskeyFacts(
  page: Pick<Page, "platform">,
  device: ReadonlyStore<{ passkeyMap: string | null }>,
  { qx, qy }: R1PublicKeyArg,
): PasskeyFacts | undefined {
  const record = page.platform.identityMap.authenticatorFor(
    device.get().passkeyMap,
    `${qx.slice(2)}${qy.slice(2)}`,
  )
  if (!record) return undefined
  return {
    ...(record.prfAaguid && { aaguid: record.prfAaguid }),
    securityKey: record.securityKey === true,
    ...(record.backupEligible !== undefined && { backupEligible: record.backupEligible }),
  }
}

/** Assemble the deposit-driven registration session deps (shared by claimTag + the retry sign deps). */
export async function registrationSessionDeps(
  handle: string,
  keys: OnboardingKeys,
  page: Pick<RegistrationPage, "config" | "chain"> &
    Pick<Page, "now" | "platform"> & { config: { rpId: string } },
  networkId: string,
  own: {
    registrations: RegistrationStore
    sipaDeposits: Pick<SipaDeposits, "apply">
    accountRecord: AccountOf
    signup: Pick<SignupStash, "grantToken">
    page: { registrationTurn: Turn }
    device: ReadonlyStore<{ passkeyMap: string | null }>
  },
  onStage?: (stage: OxideRegistrationStage) => void,
): Promise<OxideRegistrationSessionDeps> {
  const l2Address = keys.account.getAddress().toString() as Hex
  // A sign-up backup is in the account's passkey set, so the registration installs it beside the root.
  const { passkeyMap } = own.device.get()
  const { identityMap } = page.platform
  const backup = identityMap.accountBackupFor(passkeyMap, page.config.rpId, l2Address)
  const { tuple, env, publicClient } = await page.chain.oxideEnv.read()
  return {
    ...(await registrationAddressDeps(
      handle,
      keys.secretKey,
      l2Address,
      page,
      networkId,
      own.sipaDeposits,
      undefined,
      own.signup.grantToken(handle),
    )),
    // Only a session mints an address a deposit will be asked for; recovery's search never does.
    deriveRegistrationSipa: createRegistrationSipaDeriver({
      publicClient,
      env,
      tuple,
      mints: true,
    }),
    r1Key: pubkeyToR1KeyArg(keys.pubkeyHex),
    passkey: await oxideAccountPasskey(keys.account.getAuthProvider()),
    credentialId: await requireCredentialId(own.accountRecord),
    ...(identityMap.authenticatorFor(passkeyMap, keys.pubkeyHex)?.nonDiscoverable && {
      nonDiscoverable: true,
    }),
    passkeyFacts: (key) => devicePasskeyFacts(page, own.device, key),
    ...(backup && {
      backup: {
        pubkey: pubkeyToR1KeyArg(backup.pubkeyHex),
        credentialId: backup.credentialId,
        envelope: backup.envelope,
        ...(backup.pointer && { pointer: backup.pointer }),
        ...(backup.nonDiscoverable && { nonDiscoverable: true }),
      },
    }),
    registrations: own.registrations,
    turn: own.page.registrationTurn,
    onStage,
  }
}

/**
 * What rebuilding a registration's broadcast needs: re-derive the SIPA, re-request the claim,
 * re-sign the consent. The bootstrap key gates `/domain/sign` directly, so this arms on any
 * deployment with an unlocked wallet.
 */
export async function buildRetrySignDeps(
  grantToken: string | undefined,
  keys: OnboardingKeys,
  page: Pick<RegistrationPage, "config" | "chain"> & Pick<Page, "now" | "platform">,
  networkId: string,
  deposits: Pick<SipaDeposits, "get" | "apply">,
  account: AccountOf,
  device: ReadonlyStore<{ passkeyMap: string | null }>,
): Promise<OxideSignDeps> {
  const { tuple, env, publicClient } = await page.chain.oxideEnv.read()
  return {
    masterSecret: keys.secretKey,
    accountService: accountServiceFor(page.config, keys, page.now, grantToken),
    r1Key: pubkeyToR1KeyArg(keys.pubkeyHex),
    passkey: await oxideAccountPasskey(keys.account.getAuthProvider()),
    credentialId: await requireCredentialId(account),
    nonDiscoverable: ({ qx, qy }) =>
      page.platform.identityMap.authenticatorFor(
        device.get().passkeyMap,
        `${qx.slice(2)}${qy.slice(2)}`,
      )?.nonDiscoverable === true,
    passkeyFacts: (key) => devicePasskeyFacts(page, device, key),
    l1: createOxideL1Reader(publicClient),
    deriveRegistrationSipa: createRegistrationSipaDeriver({
      publicClient,
      env,
      tuple,
    }),
    seedSipaDeposit: makeRegistrationDepositSeeder(deposits, {
      feeToken: env.feeToken,
      l1ChainId: env.l1ChainId,
      networkId,
      now: page.now,
    }),
    seededSipaSalt: seededRegistrationSalt(deposits),
  }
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
  { chain }: Pick<RegistrationPage, "chain">,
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
