// The wallet's sign-in for a device that has never held the account, over a passkey's answer, and
// the account a sign-up's new passkey opens. Neither sends anything.
import type { Fr } from "@aztec-labs/foundation/curves/bn254"
import { WalletError } from "@obsidion/core/errors"
import {
  deriveBootstrapKey,
  matchWireNameHash,
  readInstalledPasskeyKey,
  registryCandidateProbe,
  requireVerifiedIdentity,
  resolveOxideIdentity,
  resolveRecoveredMsk,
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
}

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

/** The account a passkey opens: steps 1 to 3 of the mobile doc's "Signing in". */
export async function signIn(chain: SignInChain, answer: PasskeyAssertion): Promise<SignedIn> {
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
  if (installed.kind === "none") throw new NoWalletForPasskeyError()
  if (installed.kind === "ambiguous") throw new AmbiguousPasskeyError()
  if (installed.kind === "incomplete")
    throw new WalletError("account.unlockFailed", "the account lists more keys than were read")
  const { passkeys, pubkeyHex } = installed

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
    [{ name: "registry", probes: [registryCandidateProbe(identity)] }],
  )
  if (resolved.kind === "unknown") throw new NoWalletForPasskeyError()
  if (resolved.kind === "ambiguous") throw new AmbiguousPasskeyError()
  const { msk } = resolved
  const address = await deriveAddress(msk)
  // The probe verified this identity; it is read again for the name it registered.
  const owner = deriveBootstrapKey(msk).address
  const verified = requireVerifiedIdentity(await resolveOxideIdentity(identity, owner, address))
  if (!verified) throw new NoWalletForPasskeyError()

  // The passkey carries the name it was created with; only its hash is on chain.
  const name = decodeUserHandle(assertion.userHandle)
  const tag = matchWireNameHash(name, chain.ensDomain, verified.nameHash)
  return {
    msk,
    address,
    pubkeyHex,
    credentialId: answer.credentialId,
    passkeys,
    ...(tag && { tag }),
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
