/**
 * What a registration's session and broadcast retries need from the wallet's keys: the account
 * service it claims with, the address it derives and the passkey the sweep installs. Each front
 * supplies its account service and its chain's registration env.
 */
import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { Hex, PublicClient } from "viem"
import type { PrivateKeyAccount } from "viem/accounts"
import { SANDBOX_REGISTRATION_BENEFICIARY_ID } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { ObsidionAccount } from "@obsidion/sdk"
import type { AccountRecord } from "../../engine/account/account"
import type { QueryEntry } from "../../engine/runtime/query"
import type { RegistrationStore } from "../../engine/registration/registrations"
import type { SipaDeposits } from "../../engine/deposits/sipaDeposits"
import type { Turn } from "../../engine/store/turns"
import { AccountServiceClient, type BootstrapKeyProvider } from "../../oxide/accountServiceClient"
import { deriveBootstrapKey } from "../../oxide/oxideAccountKeys"
import { oxideAccountPasskey } from "../../oxide/oxideAccountPasskey"
import type {
  OxideRegistrationEnv,
  OxideRegistrationSessionDeps,
  OxideRegistrationStage,
  OxideSignDeps,
} from "../../oxide/oxideRegistration"
import {
  createOxideL1Reader,
  createRegistrationSipaDeriver,
} from "../../oxide/oxideRegistrationDeps"
import { pubkeyToR1KeyArg } from "../../oxide/oxideWebAuthn"
import { makeRegistrationDepositSeeder, seededRegistrationSalt } from "./registrationDepositSeed"
import {
  readRegistrationSchedule,
  resolveBeneficiary,
  type SchedulePage,
} from "./registrationTerms"

/** Where a front's account service answers. Test mode skips its HTTP gate, as the sandbox does. */
export interface AccountServiceConfig {
  accountServiceUrl: string
  accountServiceTestMode: boolean
}

/** The deployment's registration env, with the L1 client it was read through. */
export interface RegistrationEnvRead {
  tuple: OxideEnvTuple
  env: OxideRegistrationEnv
  publicClient: PublicClient
}

/** The front a registration claims and derives on: its account service and its chain's reads. */
export interface RegistrationPage {
  config: AccountServiceConfig
  chain: SchedulePage["chain"] & { oxideEnv: QueryEntry<RegistrationEnvRead> }
}

/** The unlocked wallet's keys a registration signs with. */
export interface RegistrationKeys {
  account: Pick<ObsidionAccount, "getAddress" | "getAuthProvider">
  secretKey: Fr
  /** 0x-prefixed 64-byte (x‖y) passkey R1 pubkey. */
  pubkeyHex: string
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
function bootstrapProviderFor(masterSecret: Fr): BootstrapKeyProvider {
  return bootstrapKeyProvider(deriveBootstrapKey(masterSecret))
}

export function accountServiceFor(
  config: AccountServiceConfig,
  keys: Pick<RegistrationKeys, "secretKey">,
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
  page: RegistrationPage,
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
    accountService: accountServiceFor(page.config, { secretKey }, grantToken),
    beneficiary: await resolveBeneficiary(
      page,
      envClient,
      Number(SANDBOX_REGISTRATION_BENEFICIARY_ID),
    ),
    // Read live at derivation: the committed fee must be exactly what the controller checks at
    // sweep, and signed terms (when the claim carries them) take precedence over this schedule.
    scheduleFee: () => readRegistrationSchedule(page, envClient).then((schedule) => schedule.fee),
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
    }),
  }
}

/** Assemble the deposit-driven registration session deps (shared by claimTag + the retry sign deps). */
export async function registrationSessionDeps(
  handle: string,
  keys: RegistrationKeys,
  page: RegistrationPage,
  networkId: string,
  own: {
    registrations: RegistrationStore
    sipaDeposits: Pick<SipaDeposits, "apply">
    accountRecord: AccountOf
    /** The grant an earned signup carries to its claim. */
    signup: { grantToken(handle: string): string | undefined }
    page: { registrationTurn: Turn }
  },
  onStage?: (stage: OxideRegistrationStage) => void,
): Promise<OxideRegistrationSessionDeps> {
  const l2Address = keys.account.getAddress().toString() as Hex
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
    r1Key: pubkeyToR1KeyArg(keys.pubkeyHex),
    passkey: await oxideAccountPasskey(keys.account.getAuthProvider()),
    credentialId: await requireCredentialId(own.accountRecord),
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
  keys: RegistrationKeys,
  page: RegistrationPage,
  networkId: string,
  deposits: Pick<SipaDeposits, "get" | "apply">,
  account: AccountOf,
): Promise<OxideSignDeps> {
  const { tuple, env, publicClient } = await page.chain.oxideEnv.read()
  return {
    masterSecret: keys.secretKey,
    accountService: accountServiceFor(page.config, keys, grantToken),
    r1Key: pubkeyToR1KeyArg(keys.pubkeyHex),
    passkey: await oxideAccountPasskey(keys.account.getAuthProvider()),
    credentialId: await requireCredentialId(account),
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
    }),
    seededSipaSalt: seededRegistrationSalt(deposits),
  }
}
