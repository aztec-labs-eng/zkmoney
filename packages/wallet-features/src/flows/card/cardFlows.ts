/**
 * The card flows: each is one thing the user does, run over the ports of `cardPorts.ts`. A flow throws
 * a `WalletError`, and the screen words it. None keeps state: the
 * Card System, the chain and the PXE hold the truth, and a fresh device rebuilds it from the account
 * secret (B-SFR-28).
 */
import { WalletError } from "@obsidion/core/errors"
import {
  bindFieldOf,
  cardBindMessage,
  cardRefusal,
  deriveCardAuthKey,
  type Application,
  type ApplicationResult,
  type CardSummary,
  type VaultSummary,
} from "@obsidion/front-core/headless"
import { splitAmount, type VaultHandle } from "@obsidion/sdk"
import type { CardDeps } from "./cardPorts"

const hex = (bytes: Uint8Array): string =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")

/** What a refused fast withdrawal says: the base units that the Card System could pay, and why not more. */
export function withdrawRefusal(
  error: unknown,
): { availableUnits: bigint; reasons: string[] } | undefined {
  if (!(error instanceof WalletError) || error.code !== "card.withdrawNotAvailable")
    return undefined
  const { availableUnits = "0", reasons = "" } = error.data ?? {}
  return {
    availableUnits: BigInt(availableUnits),
    reasons: reasons === "" ? [] : reasons.split(","),
  }
}

// ── Card auth ────────────────────────────────────────────────────────────────

/**
 * Derives the card auth key from the account secret and the Card System's salt, binds it to the account
 * with the account's signing key, and signs each later call with it (SH-SFR-17). Run again after the
 * account's address changes: the same secret and a new account give a new bind (rebind).
 */
export async function bindCardAuth(deps: CardDeps): Promise<void> {
  const { api, auth } = deps
  const account = auth.account.toLowerCase()
  const challenge = await api.challenge(account)
  const key = deriveCardAuthKey(
    await auth.masterSecret(),
    challenge.serverSalt,
    challenge.saltEpoch,
  )
  const cardAuthPub = hex(key.publicKey)
  const message = cardBindMessage({
    account,
    cardAuthPubHex: cardAuthPub,
    saltEpoch: challenge.saltEpoch,
    expiryMs: challenge.expiry,
  })
  const proof = await auth.signBind(bindFieldOf(message))
  await api.bind({
    account,
    cardAuthPub,
    saltEpoch: challenge.saltEpoch,
    expiry: challenge.expiry,
    ...proof,
  })
  api.useKey(account, key)
}

const REBIND_ERRORS: readonly string[] = [
  "card_auth_not_bound",
  "card_auth_bad_signature",
  "card_auth_stale",
]

/**
 * Runs a Card System call with the card auth key bound: binds first when this session has not, and
 * binds again once when the server no longer knows the key (an address change, a salt rotation).
 */
export async function withCardAuth<T>(deps: CardDeps, call: () => Promise<T>): Promise<T> {
  if (!deps.api.signedIn) await bindCardAuth(deps)
  try {
    return await call()
  } catch (error) {
    const refusal = cardRefusal(error)
    if (refusal?.status === 401 && REBIND_ERRORS.includes(refusal.error)) {
      await bindCardAuth(deps)
      return await call()
    }
    throw error
  }
}

// ── Application ──────────────────────────────────────────────────────────────

/** Sends the signed application with the phone and the email (B-UFR-1). A repeat returns the first result. */
export function applyForCard(
  deps: CardDeps,
  application: Application,
  kycProof?: string,
): Promise<ApplicationResult> {
  return withCardAuth(deps, () => deps.api.apply(application, kycProof))
}

/** Corrects the application: the same provider user keeps one record (B-UFR-30). */
export function correctApplication(
  deps: CardDeps,
  application: Application,
  kycProof?: string,
): Promise<ApplicationResult> {
  return withCardAuth(deps, () => deps.api.correctApplication(application, kycProof))
}

export function applicationStatus(deps: CardDeps): Promise<ApplicationResult> {
  return withCardAuth(deps, () => deps.api.application())
}

// ── Vaults ───────────────────────────────────────────────────────────────────

/** The first index with no Vault on chain and none known to the Card System. */
async function nextVaultIndex(deps: CardDeps): Promise<number> {
  const [found, known] = await Promise.all([
    deps.chain.scan(),
    withCardAuth(deps, () => deps.api.listVaults()),
  ])
  const used = new Set([...found.map((v) => v.index), ...known.map((v) => v.index)])
  let index = 0
  while (used.has(index)) index++
  return index
}

/** Tells the Card System about a Vault and gives it the keys that read the Vault's notes (B-UFR-25). */
export async function registerVaultWithCardSystem(deps: CardDeps, vault: VaultHandle) {
  const { privacyKeys, publicKeys, salt } = vault.keys
  return withCardAuth(deps, () =>
    deps.api.registerVault({
      address: vault.instance.address.toString(),
      index: vault.keys.index,
      storeKeys: true,
      privacyKeys: {
        nhk: privacyKeys.masterNullifierHidingSecretKey.toString(),
        ivsk: privacyKeys.masterIncomingViewingSecretKey.toString(),
        ovsk: privacyKeys.masterOutgoingViewingSecretKey.toString(),
        tsk: privacyKeys.masterTaggingSecretKey.toString(),
        mspk: privacyKeys.masterMessageSigningPublicKey.toString(),
        fbpk: privacyKeys.masterFallbackPublicKey.toString(),
        salt: salt.toString(),
        publicKeys: publicKeys.toString(),
        recovery: {
          x: `0x${vault.keys.recovery.publicKey.x.toString(16).padStart(64, "0")}`,
          y: `0x${vault.keys.recovery.publicKey.y.toString(16).padStart(64, "0")}`,
        },
      },
    }),
  )
}

/**
 * Creates a Vault and funds it from the user's balance in one L2 transaction (B-UFR-2), then registers
 * it with the Card System. `units` is token base units, at most the token's single-move cap.
 */
export async function createAndFundVault(deps: CardDeps, units: bigint): Promise<VaultHandle> {
  const vault = await deps.chain.handle(await nextVaultIndex(deps))
  await deps.chain.createAndFund(vault, units)
  await registerVaultWithCardSystem(deps, vault)
  return vault
}

/** Adds funds to a Vault, in as many transactions as the token's single-move cap needs. */
export async function topUpVault(deps: CardDeps, vault: VaultHandle, units: bigint): Promise<void> {
  for (const part of splitAmount(units, await deps.chain.maxNoteAmount())) {
    await deps.chain.topUp(vault, part)
  }
}

/** Finds each Vault of the account from the account secret, and registers it where it is not known (B-UFR-23). */
export async function recoverVaults(deps: CardDeps): Promise<VaultHandle[]> {
  const found = await deps.chain.scan()
  const handles: VaultHandle[] = []
  for (const vault of found) {
    await deps.chain.register(vault)
    await registerVaultWithCardSystem(deps, vault)
    handles.push(vault)
  }
  return handles
}

const POLL_MS = 2_000
const PAYMENT_RETRY_MS = 3_000
const PAYMENT_RETRIES = 40

/** Waits until the Card System has seen the Vault's funds on L2, which it needs before it issues a card (SH-SFR-3). */
export async function waitUntilFunded(
  deps: CardDeps,
  address: string,
  attempts = 90,
): Promise<VaultSummary> {
  for (let i = 0; i < attempts; i++) {
    const vault = await withCardAuth(deps, () => deps.api.vault(address))
    if (vault.funded) return vault
    await deps.sleep(POLL_MS)
  }
  throw new WalletError("card.unavailable", `the Card System has not seen the funds of ${address}`)
}

// ── Cards ────────────────────────────────────────────────────────────────────

/** Adds the card to its Vault with the Card System's co-signature: the Vault pays it from then on (B-UFR-32). */
async function addToVault(
  deps: CardDeps,
  vaults: readonly VaultHandle[],
  cardId: string,
): Promise<void> {
  const permit = await withCardAuth(deps, () => deps.api.cosignAddCard(cardId))
  const vault = vaults.find(
    (v) => v.instance.address.toString().toLowerCase() === permit.vault.toLowerCase(),
  )
  if (!vault)
    throw new WalletError("invariant", `no Vault ${permit.vault} among this account's Vaults`)
  await deps.chain.addCardCosigned(vault, permit)
}

/**
 * Issues the card for a funded Vault, then adds it to the Vault (SH-SFR-3, B-UFR-32). Returns the card.
 */
export async function issueCard(deps: CardDeps, vault: VaultHandle): Promise<CardSummary> {
  await waitUntilFunded(deps, vault.instance.address.toString())
  const issued = await withCardAuth(deps, () =>
    deps.api.issueCard(vault.instance.address.toString()),
  )
  await addToVault(deps, [vault], issued.id)
  const cards = await withCardAuth(deps, () => deps.api.listCards())
  const card = cards.find((c) => c.id === issued.id)
  if (!card) throw new WalletError("invariant", `card ${issued.id} is missing after its issue`)
  return card
}

export function lockCard(deps: CardDeps, cardId: string): Promise<unknown> {
  return withCardAuth(deps, () => deps.api.lock(cardId))
}

export function unlockCard(deps: CardDeps, cardId: string): Promise<unknown> {
  return withCardAuth(deps, () => deps.api.unlock(cardId))
}

/**
 * Replaces the card: the old one stops taking new purchases, a new number is issued, and the new card
 * is added to the same Vault (B-UFR-14). Purchases that started before the replacement still pay.
 */
export async function replaceCard(
  deps: CardDeps,
  cardId: string,
  vaults: readonly VaultHandle[],
): Promise<CardSummary> {
  const issued = await withCardAuth(deps, () => deps.api.replace(cardId))
  await addToVault(deps, vaults, issued.id)
  const cards = await withCardAuth(deps, () => deps.api.listCards())
  const card = cards.find((c) => c.id === issued.id)
  if (!card)
    throw new WalletError("invariant", `card ${issued.id} is missing after its replacement`)
  return card
}

export function cancelCard(deps: CardDeps, cardId: string): Promise<unknown> {
  return withCardAuth(deps, () => deps.api.cancel(cardId))
}

// ── Withdrawals ──────────────────────────────────────────────────────────────

/**
 * Fast withdrawal: the Card System co-signs what the ledger shows available, and the Vault pays the
 * user (B-UFR-17). A larger amount runs as several transactions of the token's single-move cap. When
 * the Card System refuses, nothing moves and the error says what it could pay.
 */
export async function fastWithdraw(
  deps: CardDeps,
  vault: VaultHandle,
  units: bigint,
): Promise<void> {
  const address = vault.instance.address.toString()
  for (const part of splitAmount(units, await deps.chain.maxNoteAmount())) {
    let permit
    for (let attempt = 0; permit === undefined; attempt++) {
      try {
        permit = await withCardAuth(deps, () =>
          deps.api.requestWithdrawal(address, part.toString()),
        )
      } catch (error) {
        const refusal = cardRefusal(error)
        // A payment of the Vault is in flight: the Card System sends none while a co-signed withdrawal is open.
        if (
          refusal?.status === 409 &&
          refusal.error === "payment_in_progress" &&
          attempt < PAYMENT_RETRIES
        ) {
          await deps.sleep(PAYMENT_RETRY_MS)
          continue
        }
        if (refusal?.status === 409 && refusal.error === "not_available") {
          const body = refusal.data as { availableUnits?: string; reasons?: string[] } | undefined
          throw new WalletError(
            "card.withdrawNotAvailable",
            "the Card System cannot co-sign this amount",
            {
              data: {
                availableUnits: body?.availableUnits ?? "0",
                reasons: (body?.reasons ?? []).join(","),
              },
            },
          )
        }
        throw error
      }
    }
    await deps.chain.withdraw(vault, {
      amount: BigInt(permit.units),
      nonce: permit.nonce,
      expiry: permit.expiry,
      signature: permit.signature,
    })
  }
}

/**
 * Independent withdrawal, step 1: records the request on L2 with no Card System call. The payout comes
 * `EXIT_DELAY` (42 days) after the request, and the Card System locks the card meanwhile (B-UFR-21).
 */
export function requestIndependentWithdrawal(deps: CardDeps, vault: VaultHandle, units: bigint) {
  return deps.chain.requestExit(vault, units)
}

/**
 * Independent withdrawal, step 2, from the payout time: pays what is left of the request, in parts of
 * the single-move cap. Refused before the payout time.
 */
export async function completeIndependentWithdrawal(
  deps: CardDeps,
  vault: VaultHandle,
): Promise<void> {
  const state = await deps.chain.readState(vault)
  const { exit } = state
  if (exit.requested === 0n)
    throw new WalletError("invariant", "no independent withdrawal was requested")
  if ((await deps.chain.l2Now()) < exit.payoutAt) {
    throw new WalletError("invariant", "the independent withdrawal is not due yet")
  }
  const left = exit.requested - exit.paidOut
  if (left <= 0n) return
  for (const part of splitAmount(left, await deps.chain.maxNoteAmount())) {
    await deps.chain.completeExit(vault, part)
  }
}

// ── Caps ─────────────────────────────────────────────────────────────────────

/** Changes the spending caps, in cents. They apply after the user-change delay (B-UFR-13). */
export function setSpendingCaps(
  deps: CardDeps,
  vault: VaultHandle,
  caps: { perTxnCents: bigint; perDayCents: bigint },
) {
  return deps.chain.setCaps(vault, caps)
}

// ── Recovery of control ──────────────────────────────────────────────────────

/**
 * Makes this account the controller of a Vault whose old controller it no longer has, from the account secret
 * alone (B-UFR-23, DP-8): the recovery key signs, and this account sends. The change is pending until the
 * user-change delay passes, and the old controller stays current until then. The nonce is one use.
 */
export async function recoverControl(deps: CardDeps, vault: VaultHandle): Promise<void> {
  await deps.chain.recoverController(vault, BigInt(deps.now()))
}
