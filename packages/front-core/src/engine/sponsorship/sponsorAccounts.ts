import { WalletError } from "@obsidion/core/errors"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import {
  normalizePubkeyHex,
  ObsidionAccount,
  pubkeyHexOf,
  WebAuthnAlphaAuthProvider,
  type AlphaAuthProvider,
  type ClaimSponsorContext,
  type ObsidionWallet,
  type RecoveryMetadata,
} from "@obsidion/sdk"
import { discoverFeePayer, feePayerEntry, type FeePayerEntry } from "../../core/rotation/feePayer"
import { createKeyedTurn, type KeyedTurn } from "../store/turns"
import { claimSponsorContext, claimSponsorRail } from "./claimSponsorship"

export interface SponsorAccounts {
  payer: ObsidionAccount
  acting: ObsidionAccount
}

export interface SponsorSession {
  accountRecord(l2Address: string): Promise<RecoveryMetadata | undefined>
  sessionKeys(): Promise<{ secretKey: Fr; authProvider: AlphaAuthProvider } | undefined>
  providerFor(passkey: {
    credentialId: string
    pubkeyHex: string
    passkeys: readonly string[]
  }): AlphaAuthProvider
  recordFeePayer(credentialId: string, fpc: string, payer: FeePayerEntry): Promise<void>
}

export interface SponsorAccountsDeps {
  wallet: ObsidionWallet
  session: SponsorSession
  registering: KeyedTurn
  holdsSubscription(account: ObsidionAccount): Promise<boolean>
}

const sameKey = (a: string, b: string) => normalizePubkeyHex(a) === normalizePubkeyHex(b)

export async function sponsorAccounts(
  deps: SponsorAccountsDeps,
  acting: ObsidionAccount,
  sponsor: ClaimSponsorContext,
): Promise<SponsorAccounts> {
  const self = { payer: acting, acting }
  const record = await deps.session.accountRecord(acting.getAddress().toString())
  if (!record) return self
  const fpc = sponsor.fpcAddress.toString()
  const entry = feePayerEntry(record, fpc)
  if (entry) {
    if (sameAddress(entry.address, acting.getAddress())) return self
    return { payer: await payerAccount(deps, record, entry), acting }
  }
  const keys = record.passkeySet ?? [record.pubkey]
  if (keys.length < 2 || (await deps.holdsSubscription(acting))) return self
  const found = await discoverFeePayer(keys, async (passkey) => {
    const account = await singleKeyAccount(deps, record, passkey)
    return {
      address: account.getAddress().toString(),
      subscribed: await deps.holdsSubscription(account),
    }
  })
  if (!found) return self
  await deps.session.recordFeePayer(record.credentialId, fpc, found)
  return { payer: await payerAccount(deps, record, found), acting }
}

const sameAddress = (a: string, b: AztecAddress) => a.toLowerCase() === b.toString().toLowerCase()

async function payerAccount(
  deps: SponsorAccountsDeps,
  record: RecoveryMetadata,
  entry: FeePayerEntry,
): Promise<ObsidionAccount> {
  const account = await singleKeyAccount(deps, record, entry.passkey)
  if (!sameAddress(entry.address, account.getAddress())) {
    throw new WalletError("invariant", "the fee payer's key does not derive the account it names")
  }
  return account
}

export async function singleKeyAccount(
  deps: Pick<SponsorAccountsDeps, "wallet" | "session" | "registering">,
  record: RecoveryMetadata,
  passkey: string,
  mode: "held" | "sign" = "held",
): Promise<ObsidionAccount> {
  const keys = await deps.session.sessionKeys()
  if (!keys) throw new WalletError("account.locked", "no session keys to resolve the fee payer")
  const address = await deps.wallet.deriveAccountAddress(keys.secretKey, [passkey])
  return deps.registering(address.toString().toLowerCase(), async () => {
    if (mode === "held") {
      const held = await heldAccount(deps.wallet, address)
      if (held) return held
    }
    const signs = await signsFor(keys.authProvider, record, passkey)
    if (mode === "sign" && !signs)
      throw new WalletError("invariant", "this session's passkey cannot sign for it")
    const provider = providerOver(deps.session, record, passkey, signs)
    if ((await deps.session.sessionKeys())?.authProvider !== keys.authProvider) {
      throw new WalletError(
        "account.sessionChanged",
        "the session changed while the passkey prompt was open",
      )
    }
    return deps.wallet.createObsidionAccount(keys.secretKey, provider)
  })
}

async function heldAccount(
  wallet: ObsidionWallet,
  address: AztecAddress,
): Promise<ObsidionAccount | undefined> {
  try {
    const account = await wallet.getAccountFromAddress(address)
    return account instanceof ObsidionAccount ? account : undefined
  } catch {
    return undefined
  }
}

async function signsFor(
  sessionProvider: AlphaAuthProvider,
  record: RecoveryMetadata,
  passkey: string,
): Promise<boolean> {
  return sameKey(record.pubkey, passkey) && sameKey(await pubkeyHexOf(sessionProvider), passkey)
}

function providerOver(
  session: SponsorSession,
  record: RecoveryMetadata,
  passkey: string,
  signs: boolean,
): AlphaAuthProvider {
  if (signs) {
    return session.providerFor({
      credentialId: record.credentialId,
      pubkeyHex: passkey,
      passkeys: [passkey],
    })
  }
  const bytes = Buffer.from(normalizePubkeyHex(passkey), "hex")
  return new WebAuthnAlphaAuthProvider(
    bytes.subarray(0, 32),
    bytes.subarray(32, 64),
    () =>
      Promise.reject(
        new WalletError("invariant", "this session's passkey cannot sign for the fee payer"),
      ),
    [passkey],
  )
}

export interface SponsorQuery extends Pick<SponsorAccountsDeps, "wallet" | "holdsSubscription"> {
  account: ObsidionAccount
  session: { auth: SponsorSession }
}

export interface PageSponsors {
  accounts(query: SponsorQuery, sponsor: ClaimSponsorContext): Promise<SponsorAccounts>
  registering: KeyedTurn
  context: typeof claimSponsorContext
  rail: typeof claimSponsorRail
}

export function pageSponsors(): PageSponsors {
  const registering = createKeyedTurn()
  return {
    registering,
    accounts: ({ wallet, account, session, holdsSubscription }, sponsor) =>
      sponsorAccounts(
        { wallet, session: session.auth, registering, holdsSubscription },
        account,
        sponsor,
      ),
    context: claimSponsorContext,
    rail: claimSponsorRail,
  }
}
