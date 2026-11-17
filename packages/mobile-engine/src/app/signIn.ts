// The wallet's sign-in for a device that has never held the account, over a passkey's answer, and
// the account a sign-up's new passkey opens. Neither sends anything.
import type { Fr } from "@aztec-labs/foundation/curves/bn254"
import { WalletError } from "@obsidion/core/errors"
import {
  anchorTiers,
  confirmTag,
  deriveBootstrapKey,
  readInstalledPasskeyKey,
  requireVerifiedIdentity,
  reservedNameHashes,
  reservedTagMatch,
  resolveOxideIdentity,
  resolveRecoveredMsk,
  tagMatches,
  type AccountServiceConfig,
  type EnteredClaim,
  type OxideIdentityDeps,
  type OxideL1Reader,
} from "@obsidion/front-core"
import {
  AmbiguousPasskeyError,
  NoWalletForPasskeyError,
  bytesToHex,
  candidatePubkeys,
  candidatesFrom,
  decodeUserHandle,
  preferredSlot,
  recoverPubkeyFromAssertions,
  type PasskeyAssertResult,
  type PasskeyCreation,
} from "@obsidion/passkey-web"
import { deriveMskFromPrfOutput } from "@obsidion/sdk"
import { assertionResult } from "../platform/passkeyCeremony"
import type { PasskeyAssertion } from "../protocol"

/** What the sign-in reads the chain through. */
export interface SignInChain {
  /** The account address a master key and a key set (64-byte x‖y hex each, in any order) derive. */
  deriveAddress(msk: Fr, passkeys: readonly string[]): Promise<string>
  /** What names an account on Ethereum, with the reader that also lists an account's keys. */
  identity: OxideIdentityDeps & { reader: OxideL1Reader }
  /** The domain every name registers under. */
  ensDomain: string
  /** Where a sign-up reserves its tag, which names an account no deposit has registered yet. */
  accountService: AccountServiceConfig
}

/**
 * What names an account whose passkey carries none of its tags. Only a tag's hash is on chain and
 * in the claim ledger, so the person types the tag.
 */
export type TagToConfirm =
  /** The name the Registry's record registered. */
  | { registered: EnteredClaim }
  /** The tags the claim ledger holds for a sign-up that never paid. */
  | { reserved: { nameHashes: Parameters<typeof reservedTagMatch>[0]; ensDomain: string } }

/** What a sign-in found. It stays in the page. */
export interface SignedIn {
  msk: Fr
  address: string
  /** The key of the passkey that signed in, 64 bytes x‖y hex. */
  pubkeyHex: string
  /** That passkey's credential id, base64url. */
  credentialId: string
  /** Every key the account lists. */
  passkeys: readonly string[]
  tag?: string
  /** The tag the claim ledger holds for an account no deposit has registered yet. */
  reserved?: string
  /** Set when the passkey carries none of the account's tags: `nameAccount` names it. */
  unnamed?: TagToConfirm
}

/** A PRF read without user verification is another secret, so it is never the account's. */
function requireVerified(answer: { userVerified?: boolean }) {
  if (answer.userVerified !== true)
    throw new WalletError("account.unlockFailed", "the passkey answered without user verification")
}

/** The master key each PRF slot derives, behind the wallet's own gates on the answer. */
function masterKeys(assertion: PasskeyAssertResult): { first?: Fr; second?: Fr } {
  requireVerified(assertion)
  // The page runs in the iOS app alone, so a refusal is worded for an iPhone.
  const prf = candidatesFrom(assertion, "ios")
  return {
    ...(prf.first && { first: deriveMskFromPrfOutput(prf.first) }),
    ...(prf.second && { second: deriveMskFromPrfOutput(prf.second) }),
  }
}

/**
 * The key of a passkey that no account on Ethereum lists, which one signature cannot name: the two
 * it recovers to are narrowed by the passkey's answer just before, which must derive the same
 * master keys. With no earlier answer, the passkey is asked once more.
 */
async function settledKey(
  assertion: PasskeyAssertResult,
  candidates: { first?: Fr; second?: Fr },
  earlier: PasskeyAssertion | undefined,
) {
  if (!earlier)
    throw new WalletError(
      "account.unlockWithPasskey",
      "no account on Ethereum lists the passkey's key, so the passkey is asked once more",
    )
  const before = assertionResult(earlier)
  const again = masterKeys(before)
  const same = (a?: Fr, b?: Fr) => a?.toString() === b?.toString()
  if (!same(again.first, candidates.first) || !same(again.second, candidates.second))
    throw new WalletError("account.unlockFailed", "the passkey's two answers derive other keys")
  const pubkeyHex = bytesToHex(await recoverPubkeyFromAssertions(before, assertion))
  // An account no deposit registered has had no key added: it lists its passkey's alone.
  return { pubkeyHex, passkeys: [pubkeyHex] }
}

/**
 * The account a passkey opens: steps 1 to 3 of the mobile doc's "Signing in". `earlier` is the
 * same passkey's previous answer, when that one found no key on Ethereum.
 */
export async function signIn(
  chain: SignInChain,
  answer: PasskeyAssertion,
  earlier?: PasskeyAssertion,
): Promise<SignedIn> {
  const assertion = assertionResult(answer)
  const candidates = masterKeys(assertion)
  const keys = [candidates.first, candidates.second].filter((msk) => msk !== undefined)

  const { identity } = chain
  const factories = [
    ...new Map(
      identity.catalog.map((g) => [g.accountFactory.toLowerCase(), g.accountFactory]),
    ).values(),
  ]
  // With no factory to predict an account from, finding none says nothing about the passkey.
  if (factories.length === 0)
    throw new WalletError("wallet.notReady", "no account factory to predict an account from")
  const installed = await readInstalledPasskeyKey(keys, await candidatePubkeys(assertion), {
    reader: identity.reader,
    registry: identity.registry,
    accountFactories: factories,
  })
  if (installed.kind === "ambiguous") throw new AmbiguousPasskeyError()
  if (installed.kind === "incomplete")
    throw new WalletError("account.unlockFailed", "the account lists more keys than were read")
  const { passkeys, pubkeyHex } =
    installed.kind === "found" ? installed : await settledKey(assertion, candidates, earlier)

  // Each candidate's address is asked for more than once, and deriving one builds its contract.
  const derived = new Map<string, Promise<string>>()
  const deriveAddress = (msk: Fr) => {
    const key = msk.toString()
    const address = derived.get(key) ?? chain.deriveAddress(msk, passkeys)
    derived.set(key, address)
    return address
  }
  const resolved = await resolveRecoveredMsk(
    {
      candidates,
      preferredSlot: preferredSlot(assertion.authenticatorAttachment),
      candidateSource: "webauthn",
    },
    deriveAddress,
    anchorTiers(chain.accountService, identity),
  )
  if (resolved.kind === "unknown") throw new NoWalletForPasskeyError()
  if (resolved.kind === "ambiguous") throw new AmbiguousPasskeyError()
  const { msk } = resolved
  const address = await deriveAddress(msk)
  const opened = { msk, address, pubkeyHex, credentialId: answer.credentialId, passkeys }
  // The passkey carries the name it was created with; only its hash is on chain and in the ledger.
  const name = decodeUserHandle(assertion.userHandle)
  const bootstrap = deriveBootstrapKey(msk)

  if (resolved.tier === "reservation") {
    // A sign-up that never paid: the claim ledger alone names it, under the tag it reserved.
    const nameHashes = await reservedNameHashes(bootstrap, chain.accountService)
    const reserved = name && reservedTagMatch(nameHashes, chain.ensDomain, name)
    if (reserved) return { ...opened, reserved }
    return { ...opened, unnamed: { reserved: { nameHashes, ensDomain: chain.ensDomain } } }
  }
  // The probe verified this identity; it is read again for the name it registered.
  const verified = requireVerifiedIdentity(
    await resolveOxideIdentity(identity, bootstrap.address, address),
  )
  if (!verified) throw new NoWalletForPasskeyError()
  const claim = { nameHash: verified.nameHash, address, ensDomain: chain.ensDomain }
  const tag = name ? tagMatches(claim, name) : null
  return { ...opened, ...(tag ? { tag } : { unnamed: { registered: claim } }) }
}

/**
 * `found` under the tag the person typed, in the form that hashes to the account's. A tag that isn't
 * the account's fails with `onboarding.tagMismatch`, as in the web wallet's sign-in.
 */
export function nameAccount(found: SignedIn, typed: string): SignedIn {
  const { unnamed, ...account } = found
  if (!unnamed) throw new WalletError("invariant", "the passkey carries the account's tag")
  if ("registered" in unnamed)
    return { ...account, tag: confirmTag(unnamed.registered, typed).handle }
  const { nameHashes, ensDomain } = unnamed.reserved
  const reserved = reservedTagMatch(nameHashes, ensDomain, typed)
  if (!reserved)
    throw new WalletError("onboarding.tagMismatch", undefined, { data: { handle: typed } })
  return { ...account, reserved }
}

/**
 * The page's passkey answers to its sign-ins. A passkey that no account on Ethereum lists answers
 * twice: its first answer is kept for the next one of the same passkey, which settles its key, and
 * goes to every lookup that next sign-in runs.
 */
export function keptAnswers() {
  let unsettled: PasskeyAssertion | undefined
  return async <T>(
    answer: PasskeyAssertion,
    signIn: (earlier: PasskeyAssertion | undefined) => Promise<T>,
  ): Promise<T> => {
    const earlier = unsettled?.credentialId === answer.credentialId ? unsettled : undefined
    unsettled = undefined
    try {
      return await signIn(earlier)
    } catch (e) {
      if (!earlier && e instanceof WalletError && e.code === "account.unlockWithPasskey")
        unsettled = answer
      throw e
    }
  }
}

/**
 * The new account of a sign-up's passkey: the master key its PRF derives, with its key alone, as
 * the web wallet's account creation lists it. Nothing on Ethereum names the account yet.
 */
export async function signUp(
  deriveAddress: SignInChain["deriveAddress"],
  passkey: PasskeyCreation,
): Promise<SignedIn> {
  // The read stood in for a creation that gave no PRF.
  requireVerified(passkey.chained ?? passkey.created)
  const msk = deriveMskFromPrfOutput(passkey.prfOutput)
  const pubkeyHex = bytesToHex(passkey.created.pubkey)
  const passkeys = [pubkeyHex]
  const { credentialId } = passkey.created
  return { msk, address: await deriveAddress(msk, passkeys), pubkeyHex, credentialId, passkeys }
}
