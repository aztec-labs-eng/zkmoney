// The wallet's sign-in over a passkey's answer, for a device that has never held the account and
// for a new account this phone holds before its @tag registers. It reads Ethereum and sends nothing.
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { bestEffort, diagnosticText, WalletError } from "@obsidion/core/errors"
import type { OxideEnvTuple, PrfSlot } from "@obsidion/core/types"
import {
  answeringKey,
  claimedTag,
  collectingDeriver,
  deriveBootstrapKey,
  envelopeSlot,
  generationFactories,
  installedCredentials,
  installedPasskeyOf,
  isZeroHash,
  openMasterKey,
  readInstalledPasskeyKey,
  registryCandidateProbe,
  signIn as verifyAnswer,
  type OxideIdentityDeps,
  type OxideL1Reader,
} from "@obsidion/front-core/headless"
import {
  base64UrlToBytes,
  candidatePubkeys,
  candidatesFrom,
  decodeUserHandle,
  hexToBytes,
  preferredSlot,
  prfOutputsOf,
  providerNameFor,
  type PasskeyAssertResult,
  type PasskeyCreateResult,
} from "@obsidion/passkey-web"
import {
  deriveMskFromPrfOutput,
  predictAccountAddressLocally,
  type AccountRecord,
} from "@obsidion/sdk"
import type { Address } from "viem"
import type { PasskeyByTagLookup } from "@obsidion/wallet-features/flows/onboarding/findPasskeyByTag"
import { assertionResult } from "../platform/passkeyCeremony"
import type { AccountPasskey, PasskeyAssertion, PhoneKeySignIn } from "../protocol"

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
  /**
   * The keys of this phone's phone keys that an account with one of the master keys `msks` may list
   * beside its passkey, as a new account the phone holds may.
   */
  phoneKeys?(msks: readonly Fr[]): Promise<readonly string[]>
  /**
   * The key sets this phone's sign-ups saved for the accounts it holds. A new account with a second
   * key derives from both, and L1 lists neither until its @tag registers.
   */
  keySets?: readonly (readonly string[])[]
  /** The keys L1 lists for a tag's account, which name a backup passkey's account. */
  byTag(tag: string): Promise<PasskeyByTagLookup>
  /**
   * The rollups this deployment cut over from, read only once this rollup opens no account for the
   * passkey. Their L1 registries are this rollup's, so an account there keeps its name.
   */
  retiredRollups(): Promise<readonly Pick<OxideEnvTuple, "rollupVersion" | "accountFactory">[]>
  /** The web wallet, which upgrades an account still on a retired rollup. */
  webWallet: string
}

/**
 * The web wallet that upgrades the account a sign-in refused, when that account is still on a
 * rollup this deployment cut over from. Only the web wallet reads that rollup.
 */
export const upgradesAt = (e: unknown): string | undefined =>
  e instanceof WalletError && e.code === "identity.unverified" ? e.data?.webWallet : undefined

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
  /** A phone key opened the account, and the passkey is the one the phone remembers it by. */
  byPhoneKey?: true
  /** The bare form of `typed` when it is the account's tag, which the chain holds only the hash of. */
  name(typed: string): string | undefined
}

/** The master key each PRF slot derives, behind the first passkey's backup gate. */
function masterKeys(assertion: PasskeyAssertResult): { first?: Fr; second?: Fr } {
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
  // A PRF read without user verification is another secret, so it is never the account's.
  if (!assertion.userVerified)
    throw new WalletError("account.unlockFailed", "the passkey answered without user verification")
  let candidates: ReturnType<typeof masterKeys>
  try {
    candidates = masterKeys(assertion)
  } catch (refusal) {
    // As on the web, a backup on one device opens its envelope: the gate is the first passkey's.
    if (!(refusal instanceof WalletError && refusal.code === "passkey.deviceBound")) throw refusal
    const backup = await backupAccount(chain, assertion, await candidatePubkeys(assertion))
    if (backup) return backup
    throw refusal
  }
  const keys = [candidates.first, candidates.second].filter((msk) => msk !== undefined)
  try {
    return await signInHere(chain, assertion, candidates, keys)
  } catch (error) {
    if (!opensNoAccountHere(error)) throw error
    // A check that fails leaves the refusal this rollup gave.
    const retired = await bestEffort("unknown", rollupLeftBehind(chain, keys))
    if (!retired) throw error
    throw new WalletError(
      "identity.unverified",
      `the passkey's account is still on rollup ${retired}, which this deployment cut over from`,
      { cause: error, data: { webWallet: chain.webWallet, rollupVersion: retired } },
    )
  }
}

/** This rollup holds no account for the passkey, or one it can't confirm. */
const opensNoAccountHere = (error: unknown) =>
  error instanceof WalletError &&
  (error.code === "passkey.noWallet" || error.code === "identity.unverified")

/**
 * The retired rollup the passkey's account still names, if any. Each master key the passkey's PRF
 * gives predicts one account per factory, the same way on every rollup. An account the Registry
 * names is registered, and its record names the rollup it last moved to. Nothing here opens the
 * account: its address on another Aztec generation takes that generation's code to derive.
 */
async function rollupLeftBehind(chain: SignInChain, keys: readonly Fr[]) {
  const retired = await chain.retiredRollups()
  const versions = new Set(retired.map((tuple) => tuple.rollupVersion))
  if (versions.size === 0) return undefined
  const { reader, registry } = chain.identity
  const factories = new Map(
    [
      ...generationFactories(chain.identity),
      ...retired.flatMap((tuple) =>
        tuple.accountFactory ? [tuple.accountFactory as Address] : [],
      ),
    ].map((factory) => [factory.toLowerCase(), factory]),
  )
  const metadataRegistry = await reader.readAccountMetadataRegistry(registry)
  const named = await Promise.all(
    [...factories.values()].flatMap((factory) =>
      keys.map(async (msk) => {
        const account = predictAccountAddressLocally(factory, deriveBootstrapKey(msk).address)
        if (isZeroHash(await reader.readNameOf(registry, account))) return undefined
        return (await reader.readUserRecord(metadataRegistry, account))?.rollupVersion.toString()
      }),
    ),
  )
  return named.find((version) => version !== undefined && versions.has(version))
}

/** The account this rollup opens for the passkey. */
async function signInHere(
  chain: SignInChain,
  assertion: PasskeyAssertResult,
  candidates: ReturnType<typeof masterKeys>,
  keys: readonly Fr[],
): Promise<SignedIn> {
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
  if (installed.kind === "ambiguous") throw new WalletError("passkey.ambiguous")
  if (installed.kind === "incomplete") throw unreadKeys()
  return registered(
    chain,
    [decodeUserHandle(assertion.userHandle)],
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
  if (!pubkeys.includes(pubkeyHex)) throw new WalletError("passkey.noWallet")
  const { credentialId } = assertion
  const opening = { envelope: parsed.envelope, prf: prfOutputsOf(assertion), credentialId }
  const found = await envelopeAccount(chain, read, opening, [tag], pubkeyHex)
  return { ...found, backup: true }
}

/** What `byTag` reads for a tag that names an account. */
type TagKeys = Extract<PasskeyByTagLookup, { kind: "resolved" }>

/**
 * The account `read` names, whose master key one of `opening`'s PRF outputs opens from its
 * envelope, signed in with the key `pubkeyHex`. An envelope that doesn't open is
 * `account.unlockFailed`.
 */
async function envelopeAccount(
  chain: Pick<SignInChain, "deriveAddress" | "identity" | "ensDomain">,
  read: TagKeys,
  opening: Omit<Parameters<typeof openMasterKey>[0], "account">,
  names: readonly (string | undefined)[],
  pubkeyHex: string,
): Promise<SignedIn> {
  const opened = await openMasterKey({ ...opening, account: read.account }).catch((e: unknown) => {
    if (e instanceof WalletError && e.code === "passkey.envelopeUnopened")
      throw new WalletError("account.unlockFailed", diagnosticText(e))
    throw e
  })
  const slot = envelopeSlot(opening.envelope)
  const msk = Fr.fromBuffer(Buffer.from(opened))
  const passkeys = [...new Set(read.keys.map((key) => key.pubkeyHex))]
  return registered(chain, names, { [slot]: msk }, slot, { passkeys, pubkeyHex })
}

/**
 * The account the Registry's record names under `passkeys`, for one of `candidates`. `names` are
 * the tags the account may go by, which name it when the chain holds only its tag's hash.
 */
async function registered(
  chain: Pick<SignInChain, "deriveAddress" | "identity" | "ensDomain">,
  names: readonly (string | undefined)[],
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
      names: [...names],
    },
  )
  if (step.kind === "ambiguous") throw new WalletError("passkey.ambiguous")
  if (step.kind === "unverified") throw unverifiedIdentity(step.accounts)
  if (step.kind !== "claimed") throw new WalletError("passkey.noWallet")
  const { key, identity: claim, tag } = step
  const name = (typed: string | undefined) => claimedTag([typed], chain.ensDomain, claim.nameHash)
  return { msk: key.msk, address: key.address, pubkeyHex, passkeys, ...(tag && { tag }), name }
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/**
 * The account a phone key opens: `tag`'s, whose keys on Ethereum list the phone key with an
 * envelope, which its secret opens to the master key as a backup passkey's PRF does. The passkey
 * the phone remembers the account by (`credentialId`) stays the key that signed in, so the account
 * opens as after a sign-in with it, and that passkey signs what the phone key can't. No passkey
 * answers here, so no gate on a passkey's answer applies.
 */
export async function phoneKeySignIn(
  chain: Pick<SignInChain, "deriveAddress" | "identity" | "ensDomain" | "byTag">,
  { tag, credentialId, phoneKey }: PhoneKeySignIn,
): Promise<SignedIn> {
  const read = await chain.byTag(tag)
  if (read.kind !== "resolved") throw new WalletError("passkey.noWallet", `@${tag} lists no keys`)
  const own = answeringKey(read.keys, phoneKey.credentialId)
  if (
    own?.by !== "hash" ||
    own.key.parsed.kind !== "envelope-prefixed" ||
    !same(own.key.pubkeyHex, phoneKey.pubkey)
  )
    throw new WalletError("account.unlockFailed", `@${tag} doesn't list this phone key`)
  const passkey = answeringKey(read.keys, credentialId)
  if (!passkey) throw new WalletError("account.unlockFailed", `@${tag} doesn't list its passkey`)
  const opening = {
    envelope: own.key.parsed.envelope,
    prf: { first: hexToBytes(phoneKey.secret) },
    credentialId: phoneKey.credentialId,
  }
  const found = await envelopeAccount(chain, read, opening, [tag], passkey.key.pubkeyHex)
  return { ...found, byPhoneKey: true, ...(passkey.by === "hash" && { backup: true }) }
}

/** Each key set once, whatever its order: a phone key's set may also be a saved one. */
function distinct(sets: readonly (readonly string[])[]) {
  const byKeys = new Map<string, readonly string[]>()
  for (const set of sets) {
    const keys = set.map((key) => key.toLowerCase()).sort()
    byKeys.set(keys.join(), set)
  }
  return [...byKeys.values()]
}

/** The key holds a registered account this device cannot confirm, worded as front-core words it. */
const unverifiedIdentity = (accounts: readonly string[]) =>
  new WalletError(
    "identity.unverified",
    "this passkey holds a registered account this device cannot confirm: " + accounts.join(", "),
  )

/**
 * A new account this phone holds, which no Registry record names until its @tag registers: a
 * phone with no Face ID copy of its key opens it with the passkey alone. The address must be one
 * the page's PXE kept, and of the signature's two keys, alone, beside one of this phone's phone
 * keys or in a key set its sign-up saved, only one set derives it. The only nameless account a
 * phone holds is one its own sign-up made, and that sign-up named the passkey with the tag it drew,
 * so the tag comes from the passkey's handle.
 */
async function heldAccount(
  chain: SignInChain,
  assertion: PasskeyAssertResult,
  candidates: ReturnType<typeof masterKeys>,
  pubkeys: readonly string[],
): Promise<SignedIn> {
  const tag = decodeUserHandle(assertion.userHandle)
  if (!tag || chain.held.length === 0) throw new WalletError("passkey.noWallet")
  const msks = [candidates.first, candidates.second].filter((msk) => msk !== undefined)
  const phoneKeys = (await chain.phoneKeys?.(msks)) ?? []
  const sets = pubkeys.flatMap((pubkeyHex) =>
    distinct([
      [pubkeyHex],
      ...phoneKeys.map((phoneKey) => [pubkeyHex, phoneKey]),
      ...(chain.keySets ?? []).filter((set) => set.some((key) => same(key, pubkeyHex))),
    ]).map((passkeys) => ({ pubkeyHex, passkeys })),
  )
  const steps = await Promise.all(
    sets.map(async ({ pubkeyHex, passkeys }) => ({
      pubkeyHex,
      passkeys,
      step: await verifyAnswer(
        {
          deriveAddress: collectingDeriver((msk) => chain.deriveAddress(msk, passkeys)).derive,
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
    throw new WalletError("passkey.ambiguous")
  const [match] = opened
  if (match?.step.kind === "unverified") throw unverifiedIdentity(match.step.accounts)
  // An account the Registry names lists its keys on Ethereum, and this passkey's is not among them.
  if (match?.step.kind !== "unclaimed") throw new WalletError("passkey.noWallet")
  const { msk, address } = match.step.key
  const { pubkeyHex, passkeys } = match
  return { msk, address, pubkeyHex, passkeys, tag, name: () => undefined }
}

/** The first bytes of a phone key's credential id, `zkpk`. A phone key signs payments only. */
const PHONE_KEY_MARK = [0x7a, 0x6b, 0x70, 0x6b]

const isPhoneKey = (credentialId: string) => {
  const bytes = base64UrlToBytes(credentialId)
  return PHONE_KEY_MARK.every((byte, i) => bytes[i] === byte)
}

/**
 * The passkeys a tag's read names, by the ids the web asks for (`installedCredentials`): the one
 * the account signed up with, and each backup. A phone key is left out, since it never logs in.
 * Each takes where the account's `record` says it lives, as the browser that wrote the record knew
 * it. None for a read that found no account, or one it could not finish.
 */
export function listedPasskeys(read: PasskeyByTagLookup, record?: AccountRecord): AccountPasskey[] {
  if (read.kind !== "resolved") return []
  const recorded = recordedFacts(record)
  const listed = new Map<string, AccountPasskey>()
  for (const { credentialId, backup, key } of installedCredentials(read.keys)) {
    if (listed.has(credentialId) || isPhoneKey(credentialId)) continue
    listed.set(credentialId, {
      credentialId,
      ...(backup && { backup: true as const }),
      ...recorded.get(key.pubkeyHex),
    })
  }
  return [...listed.values()]
}

/**
 * Where `record` says each of its passkeys lives, by key: the manager its creation's AAGUID names,
 * and whether it was a security key, which names a key whose AAGUID the browser hid.
 */
function recordedFacts(
  record: AccountRecord | undefined,
): Map<string, Pick<AccountPasskey, "manager" | "securityKey">> {
  const recorded = new Map<string, Pick<AccountPasskey, "manager" | "securityKey">>()
  for (const entry of record?.keys ?? []) {
    const pubkeyHex = installedPasskeyOf(entry)?.pubkeyHex
    const manager = providerNameFor(entry.facts?.aaguid)
    const securityKey = entry.facts?.securityKey === true
    if (pubkeyHex && (manager || securityKey))
      recorded.set(pubkeyHex, {
        ...(manager && { manager }),
        ...(securityKey && { securityKey: true as const }),
      })
  }
  return recorded
}

/** `work`'s value, or undefined once `opened` has settled and `graceMs` more have passed. */
export function byOpening<T>(
  work: Promise<T | undefined>,
  opened: Promise<unknown>,
  graceMs: number,
): Promise<T | undefined> {
  const late = opened
    .then(noop, noop)
    .then(() => new Promise<undefined>((done) => setTimeout(done, graceMs)))
  return Promise.race([work, late])
}

const noop = () => {}

/** The passkey a sign-up made, named by the manager its creation reported. */
export function createdPasskey({
  credentialId,
  aaguid,
}: Pick<PasskeyCreateResult, "credentialId" | "aaguid">): AccountPasskey {
  const manager = providerNameFor(aaguid)
  return { credentialId, ...(manager && { manager }) }
}
