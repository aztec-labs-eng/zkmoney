// The wallet's sign-in over a passkey's answer, for a device that has never held the account and
// for a new account this phone holds before its @tag registers. It reads Ethereum and sends nothing.
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { WalletError } from "@obsidion/core/errors"
import type { PrfSlot } from "@obsidion/core/types"
import {
  PasskeyEnvelopeError,
  answeringKey,
  claimedTag,
  collectingDeriver,
  envelopeSlot,
  generationFactories,
  openMasterKey,
  readInstalledPasskeyKey,
  registryCandidateProbe,
  signIn as verifyAnswer,
  type OxideIdentityDeps,
  type OxideL1Reader,
} from "@obsidion/front-core/headless"
import {
  AmbiguousPasskeyError,
  NoWalletForPasskeyError,
  candidatePubkeys,
  candidatesFrom,
  decodeUserHandle,
  preferredSlot,
  prfOutputsOf,
  type PasskeyAssertResult,
} from "@obsidion/passkey-web"
import { deriveMskFromPrfOutput } from "@obsidion/sdk"
import type { PasskeyByTagLookup } from "@obsidion/wallet-features/flows/onboarding/findPasskeyByTag"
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
  /** The accounts this phone's page holds, which name a new account before the Registry does. */
  held: readonly string[]
  /** The keys L1 lists for a tag's account, which name a backup passkey's account. */
  byTag(tag: string): Promise<PasskeyByTagLookup>
}

/** What a sign-in found. It stays in the page. */
export interface SignedIn {
  msk: Fr
  address: string
  /** The key of the passkey that signed in, 64 bytes x‖y hex. */
  pubkeyHex: string
  /** Every key the account lists. */
  passkeys: readonly string[]
  /** The account's tag, when the passkey carries it. */
  tag?: string
  /** The passkey is a backup: its PRF opened the master key's envelope, so it is not the root. */
  backup?: true
  /** The bare form of `typed` when it is the account's tag, which the chain holds only the hash of. */
  name(typed: string): string | undefined
}

/** The master key each PRF slot derives, behind the wallet's own gates on the answer. */
function masterKeys(assertion: PasskeyAssertResult): { first?: Fr; second?: Fr } {
  // A PRF read without user verification is another secret, so it is never the account's.
  if (!assertion.userVerified)
    throw new WalletError("account.unlockFailed", "the passkey answered without user verification")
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
  const factories = generationFactories(identity)
  // With no factory to predict an account from, finding none says nothing about the passkey.
  if (factories.length === 0)
    throw new WalletError("wallet.notReady", "no account factory to predict an account from")
  const pubkeys = await candidatePubkeys(assertion)
  const installed = await readInstalledPasskeyKey(keys, pubkeys, {
    reader: identity.reader,
    registry: identity.registry,
    accountFactories: factories,
  })
  if (installed.kind === "none")
    return (
      (await backupAccount(chain, assertion, pubkeys)) ??
      heldAccount(chain, assertion, candidates, pubkeys)
    )
  if (installed.kind === "ambiguous") throw new AmbiguousPasskeyError()
  if (installed.kind === "incomplete") throw unreadKeys()
  return registered(
    chain,
    assertion,
    candidates,
    preferredSlot(assertion.authenticatorAttachment),
    installed,
  )
}

const unreadKeys = () =>
  new WalletError("account.unlockFailed", "the account lists more keys than were read")

/**
 * The account a backup passkey opens. Its PRF derives no account, so the tag its handle carries
 * names the account. That account's L1 key for this passkey holds an envelope, which the PRF opens
 * to the master key. `undefined` when the tag's listed keys hold no envelope for this passkey.
 */
async function backupAccount(
  chain: SignInChain,
  assertion: PasskeyAssertResult,
  pubkeys: readonly string[],
): Promise<SignedIn | undefined> {
  const tag = decodeUserHandle(assertion.userHandle)
  if (!tag) return undefined
  const read = await chain.byTag(tag)
  if (read.kind !== "resolved") return undefined
  const answer = answeringKey(read.keys, assertion.credentialId)
  if (answer?.by !== "hash" || answer.key.parsed.kind !== "envelope-prefixed") return undefined
  const { pubkeyHex, parsed } = answer.key
  if (!pubkeys.includes(pubkeyHex)) throw new NoWalletForPasskeyError()
  const opened = await openMasterKey({
    envelope: parsed.envelope,
    prf: prfOutputsOf(assertion),
    account: read.account,
    credentialId: assertion.credentialId,
  }).catch((e: unknown) => {
    if (e instanceof PasskeyEnvelopeError) throw new WalletError("account.unlockFailed", e.message)
    throw e
  })
  const slot = envelopeSlot(parsed.envelope)
  const msk = Fr.fromBuffer(Buffer.from(opened))
  const passkeys = [...new Set(read.keys.map((key) => key.pubkeyHex))]
  const found = await registered(chain, assertion, { [slot]: msk }, slot, { passkeys, pubkeyHex })
  return { ...found, backup: true }
}

/** The account the Registry's record names under `passkeys`, for one of `candidates`. */
async function registered(
  chain: SignInChain,
  assertion: PasskeyAssertResult,
  candidates: { first?: Fr; second?: Fr },
  slot: PrfSlot,
  { passkeys, pubkeyHex }: { passkeys: readonly string[]; pubkeyHex: string },
): Promise<SignedIn> {
  const { identity } = chain
  const step = await verifyAnswer(
    {
      deriveAddress: collectingDeriver((msk) => chain.deriveAddress(msk, passkeys)).derive,
      tiers: [{ name: "registry", probes: [registryCandidateProbe(identity)] }],
      identity,
      ensDomain: chain.ensDomain,
    },
    {
      candidates,
      preferredSlot: slot,
      candidateSource: "webauthn",
      names: [decodeUserHandle(assertion.userHandle)],
    },
  )
  if (step.kind === "ambiguous") throw new AmbiguousPasskeyError()
  if (step.kind === "unverified") throw unverifiedIdentity(step.accounts)
  if (step.kind !== "claimed") throw new NoWalletForPasskeyError()
  const { key, identity: claim, tag } = step
  const name = (typed: string | undefined) => claimedTag([typed], chain.ensDomain, claim.nameHash)
  return { msk: key.msk, address: key.address, pubkeyHex, passkeys, ...(tag && { tag }), name }
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** The key holds a registered account this device cannot confirm, worded as front-core words it. */
const unverifiedIdentity = (accounts: readonly string[]) =>
  new WalletError(
    "identity.unverified",
    "this passkey holds a registered account this device cannot confirm: " + accounts.join(", "),
  )

/**
 * A new account this phone holds, which no Registry record names until its @tag registers: a
 * phone with no Face ID copy of its key opens it with the passkey alone. The address must be one
 * the page's PXE kept, and of the signature's two keys only one derives it. The only nameless
 * account a phone holds is one its own sign-up made, and that sign-up named the passkey with the
 * tag it drew, so the tag comes from the passkey's handle.
 */
async function heldAccount(
  chain: SignInChain,
  assertion: PasskeyAssertResult,
  candidates: ReturnType<typeof masterKeys>,
  pubkeys: readonly string[],
): Promise<SignedIn> {
  const tag = decodeUserHandle(assertion.userHandle)
  if (!tag || chain.held.length === 0) throw new NoWalletForPasskeyError()
  const steps = await Promise.all(
    pubkeys.map(async (pubkeyHex) => ({
      pubkeyHex,
      step: await verifyAnswer(
        {
          deriveAddress: collectingDeriver((msk) => chain.deriveAddress(msk, [pubkeyHex])).derive,
          tiers: [
            {
              name: "device",
              probes: [
                async (_msk, address) =>
                  chain.held.some((other) => same(other, address)) ? "anchored" : "absent",
              ],
            },
          ],
          identity: chain.identity,
          ensDomain: chain.ensDomain,
        },
        {
          candidates,
          preferredSlot: preferredSlot(assertion.authenticatorAttachment),
          candidateSource: "webauthn",
          names: [tag],
        },
      ),
    })),
  )
  const opened = steps.filter(({ step }) => step.kind !== "unknown")
  if (opened.length > 1 || opened.some(({ step }) => step.kind === "ambiguous"))
    throw new AmbiguousPasskeyError()
  const [match] = opened
  if (match?.step.kind === "unverified") throw unverifiedIdentity(match.step.accounts)
  // An account the Registry names lists its keys on Ethereum, and this passkey's is not among them.
  if (match?.step.kind !== "unclaimed") throw new NoWalletForPasskeyError()
  const { msk, address } = match.step.key
  const { pubkeyHex } = match
  return { msk, address, pubkeyHex, passkeys: [pubkeyHex], tag, name: () => undefined }
}
