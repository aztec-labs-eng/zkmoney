import type { SignInRoute } from "@obsidion/core/types"
import {
  AUTH_TYPE,
  TESTNET_TIMEOUT,
  type ObsidionAccount,
  type ObsidionWallet,
  type AlphaAuthService,
} from "@obsidion/sdk"
import type { AccountRecord } from "./account"
import { WalletError } from "../errors"
import { logger } from "../../utils/logger"

type CreateOpts = {
  prod?: boolean
  mode?: "combined" | "platform" | "security-key"
  route?: SignInRoute
  signal?: AbortSignal
  onSecurityKeyDetected?: () => Promise<boolean>
  onAccountCreated?: (account: { credentialId: string; l2Address: string }) => Promise<void> | void
}

export type MadePasskey = Awaited<ReturnType<AlphaAuthService["createPasskey"]>>

export async function makePasskey(
  authService: AlphaAuthService,
  updateStatus: (status: string) => void,
  accountName?: string,
  opts?: Pick<CreateOpts, "mode" | "route" | "signal" | "onSecurityKeyDetected">,
): Promise<MadePasskey> {
  updateStatus("Creating passkey...")
  const made = await authService.createPasskey(accountName || "Account 1", updateStatus, {
    mode: opts?.mode,
    route: opts?.route,
    signal: opts?.signal,
  })
  if (made.authenticatorType === "security-key") {
    const acknowledged = (await opts?.onSecurityKeyDetected?.()) ?? true
    if (!acknowledged) throw new WalletError("account.creationCancelled")
  }
  return made
}

export async function saveMadeAccount(
  {
    wallet: obsidionWallet,
    authService,
    accounts,
  }: {
    wallet: ObsidionWallet
    authService: AlphaAuthService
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
