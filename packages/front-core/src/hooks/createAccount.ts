import type { SignInRoute } from "@obsidion/core/types"
import {
  AUTH_TYPE,
  TESTNET_TIMEOUT,
  type ObsidionAccount,
  type ObsidionWallet,
  type AlphaAuthService,
} from "@obsidion/sdk"
import type { AccountRecord } from "../engine/account"
import { WalletError } from "../engine/errors"
import { logger } from "../utils/logger"

type CreateOpts = {
  /** A testnet or mainnet node: the account deploy waits the longer production timeout. */
  prod?: boolean
  /** CREATE dispatch: "combined" presents both (iOS 26.4+), the forced variants
   * back the fallback button. Default platform. */
  mode?: "combined" | "platform" | "security-key"
  /** The device the user picked on the laptop steps, so the browser opens on it. */
  route?: SignInRoute
  /** Ends the passkey prompt when the caller abandons the attempt. */
  signal?: AbortSignal
  /** Post-detect/pre-deploy hook: when a fresh CREATE resolves to a security
   * key, await acknowledgement of the no-backup warning before any on-chain
   * deploy. Returning false aborts (only an orphan passkey remains). */
  onSecurityKeyDetected?: () => Promise<boolean>
  /** Persist caller-owned recovery state before the new session is committed. */
  onAccountCreated?: (account: { credentialId: string; l2Address: string }) => Promise<void> | void
}

/** A created passkey and the master key it derives, with no account, record or session yet. */
export type MadePasskey = Awaited<ReturnType<AlphaAuthService["createPasskey"]>>

/**
 * Creates the passkey alone: nothing is recorded or committed, so giving it up leaves only an
 * orphan passkey. `saveMadeAccount` makes its account.
 */
export async function makePasskey(
  authService: AlphaAuthService,
  updateStatus: (status: string) => void,
  accountName?: string,
  opts?: Pick<CreateOpts, "mode" | "route" | "signal" | "onSecurityKeyDetected">,
): Promise<MadePasskey> {
  updateStatus("Creating passkey...")
  // The MSK comes out of credential creation, never in: it derives from the passkey's PRF output
  // (regenerable at login from the credential itself).
  const made = await authService.createPasskey(accountName || "Account 1", updateStatus, {
    mode: opts?.mode,
    route: opts?.route,
    signal: opts?.signal,
  })
  // A security-key wallet has no iCloud backup: the warning is acknowledged before any record,
  // deploy or committed MSK. A caller with no callback proceeds.
  if (made.authenticatorType === "security-key") {
    const acknowledged = (await opts?.onSecurityKeyDetected?.()) ?? true
    if (!acknowledged) throw new WalletError("account.creationCancelled")
  }
  return made
}

/**
 * Builds the account of a made passkey, records its recovery metadata, then commits the master key
 * and stores the account. The caller hands the returned account to the session.
 */
export async function saveMadeAccount(
  {
    wallet: obsidionWallet,
    authService,
    accounts,
  }: {
    wallet: ObsidionWallet
    authService: AlphaAuthService
    /** The signed-in session's account record, read once the secret is committed. */
    accounts: () => Pick<AccountRecord, "apply">
  },
  made: MadePasskey,
  updateStatus: (status: string) => void,
  opts?: Pick<CreateOpts, "prod" | "onAccountCreated">,
): Promise<ObsidionAccount> {
  const { authProvider, credentialId, pubkey, secretKey, prfSlot, prfAaguid } = made
  const { authenticatorType, transports } = made
  const obsidionAccount = await obsidionWallet.createObsidionAccount(secretKey, authProvider, {
    timeout: opts?.prod ? TESTNET_TIMEOUT : undefined,
    updateStatus,
  })
  const l2Address = obsidionAccount.getAddress().toString()
  logger.log("Account created at:", l2Address)

  // REQUIRED before committing the MSK: persist the recovery record so a fresh-device recover has
  // an address to verify against. A failure aborts onboarding (retryable): never an account
  // without a record.
  updateStatus("Securing recovery info...")
  await authService.recordRecoveryMetadata({
    credentialId,
    pubkey,
    l2Address,
    prfSlot,
    prfAaguid,
    isMskRoot: true,
    authenticatorType,
    transports,
  })
  await opts?.onAccountCreated?.({ credentialId, l2Address })
  updateStatus("Securing your master key...")
  await authService.commitSecret({ secretKey, authProvider })

  await storeAccount(accounts(), obsidionAccount, credentialId, pubkey, authenticatorType)
  return obsidionAccount
}

/** Creates the passkey and its account in one go: `makePasskey`, then `saveMadeAccount`. */
export async function createAccount(
  deps: Parameters<typeof saveMadeAccount>[0],
  _authType: AUTH_TYPE,
  updateStatus: (status: string) => void,
  accountName?: string,
  opts?: CreateOpts,
): Promise<ObsidionAccount> {
  logger.log("createAccount...")
  try {
    const made = await makePasskey(deps.authService, updateStatus, accountName, opts)
    return await saveMadeAccount(deps, made, updateStatus, opts)
  } catch (error) {
    logger.error("Failed to create obsidion account:", error)
    throw error
  }
}

async function storeAccount(
  accounts: Pick<AccountRecord, "apply">,
  obsidionAccount: ObsidionAccount,
  credentialId: string,
  pubkey: string,
  authenticatorType?: "platform" | "security-key",
) {
  await accounts.apply({
    type: "saved",
    completeAddress: obsidionAccount.getCompleteAddress().toString(),
    signer: { credentialId, pubkey, ...(authenticatorType ? { authenticatorType } : {}) },
  })
}
