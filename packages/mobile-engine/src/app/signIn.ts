// The wallet's sign-in over a passkey's answer, for a device that has never held the account and
// for a new account this phone holds before its @tag registers. It reads Ethereum and sends nothing.
import type { Fr } from "@aztec-labs/foundation/curves/bn254"
import { WalletError } from "@obsidion/core/errors"
import {
  claimedTag,
  collectingDeriver,
  generationFactories,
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
  type PasskeyAssertResult,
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
  /** The accounts this phone's page holds, which name a new account before the Registry does. */
  held: readonly string[]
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
  if (installed.kind === "none") return heldAccount(chain, assertion, candidates, pubkeys)
  if (installed.kind === "ambiguous") throw new AmbiguousPasskeyError()
  if (installed.kind === "incomplete")
    throw new WalletError("account.unlockFailed", "the account lists more keys than were read")
  const { passkeys, pubkeyHex } = installed

  const step = await verifyAnswer(
    {
      deriveAddress: collectingDeriver((msk) => chain.deriveAddress(msk, passkeys)).derive,
      tiers: [{ name: "registry", probes: [registryCandidateProbe(identity)] }],
      identity,
      ensDomain: chain.ensDomain,
    },
    {
      candidates,
      preferredSlot: preferredSlot(assertion.authenticatorAttachment),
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
