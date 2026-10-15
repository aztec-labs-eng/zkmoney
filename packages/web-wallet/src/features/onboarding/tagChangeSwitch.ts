/**
 * The tag change's two edges around the funding batch: carrying the old subject's entitlements to
 * the new one before an earned claim, and moving the session to the new account after the batch.
 */
import { AccountStorage, CONTACT_STORAGE_KEY } from "@obsidion/front-core"
import { getConfig } from "../../config/env"
import { rememberUsertag } from "../../platform/auth/WebPasskeyIdentityMap"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { getActiveStorageId } from "../../platform/storage/activeStorage"
import { WebStorageAdapter } from "../../platform/storage/WebStorageAdapter"
import { leavePage } from "../../platform/storage/walletStorage"
import { saveWalletIdentity } from "../identity/walletIdentity"
import { accountServiceFor, bootstrapProviderFor, type OnboardingKeys } from "./oxideOnboarding"
import type { TagChangeAccount } from "./tagChange"

/** Under the old account: where the user went. */
export const MOVED_TO_KEY = "webwallet.tagChange.movedTo"

export interface TagChangeMove {
  tag: string
  l2Address: string
  at: number
}

/** Invite code, referrals, entitlement and past-user claim move to the new passkey's subject. */
export async function carryEntitlements(next: OnboardingKeys): Promise<void> {
  const secretKey = await getAuthService().getSecretKey()
  if (!secretKey) throw new Error("wallet is locked — cannot carry your invite credit")
  await accountServiceFor(getConfig(), { secretKey }).transferEntitlements(
    bootstrapProviderFor(next.secretKey),
  )
}

/**
 * Marks the old account as moved, copies its contacts, commits the new account's session and
 * reloads into it, as `identity/logout.ts` does. Consent and the other preferences are
 * device-wide keys, so they need no copy. The marker and the copy are best effort: the batch has
 * mined, so the switch goes ahead without them.
 */
export async function switchToTagChangeAccount(
  account: TagChangeAccount,
  tag: string,
  stopPxe: () => Promise<void>,
): Promise<void> {
  const from = getActiveStorageId()
  if (from) {
    const old = new WebStorageAdapter(() => from)
    const next = new WebStorageAdapter(() => account.storageId)
    const move: TagChangeMove = { tag, l2Address: account.l2Address, at: Date.now() }
    await old
      .setItem(MOVED_TO_KEY, JSON.stringify(move))
      .catch((err) => console.warn("[tagChange] moved-to marker not saved", err))
    await old
      .getItem(CONTACT_STORAGE_KEY)
      .then((contacts) =>
        contacts === null ? undefined : next.setItem(CONTACT_STORAGE_KEY, contacts),
      )
      .catch((err) => console.warn("[tagChange] contacts not copied", err))
  }

  const { keys } = account
  // Sets the storage and credential pointers and caches the key.
  await getAuthService().commitSecret({
    secretKey: keys.secretKey,
    authProvider: keys.authProvider,
  })
  await AccountStorage.get().addWebauthnAccount(
    "Account 1",
    keys.account.getCompleteAddress().toString(),
    {
      credentialId: account.credentialId,
      pubkey: account.pubkey,
      ...(account.authenticatorType ? { authenticatorType: account.authenticatorType } : {}),
    },
  )
  await saveWalletIdentity({
    handle: tag,
    address: account.l2Address,
    claimedAt: Date.now(),
    pending: true,
  })
  await rememberUsertag(getConfig().rpId, account.credentialId, tag).catch(() => {})
  // The session already moved, so this page must go even if the PXE did not stop cleanly.
  await stopPxe().catch((err) => console.warn("[tagChange] PXE stop failed", err))
  await leavePage("/")
}
