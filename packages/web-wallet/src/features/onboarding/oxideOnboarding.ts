/**
 * Web glue for the sandbox onboarding rails, over shared front-core primitives
 * (`runOxideRegistration`, `resolveTagViaRegistry`, `buildClaimSubscribePayload`).
 * Fresh passkey-account creation is NOT here — that runs through front-core's
 * `useAccount().createAccount`, same as mobile. This module is the residue that
 * can't live in a hook: the gasless L1 NameClaim (account-service), the
 * ClaimFPC-sponsored account-setup subscribe, and the returning-user recovery
 * flows (reuse a passkey for a new tag; fresh-device enter via on-chain lookup).
 *
 * The X session is stubbed: account-service's sandbox `IS_TEST_MODE` gate
 * accepts a synthetic keyId, so `signInWithX` just adopts the handle.
 */
import { Fr } from "@aztec/aztec.js/fields"
import { NO_FROM } from "@aztec/aztec.js/account"
import { Contract } from "@aztec/aztec.js/contracts"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { loadContractArtifact, type ContractArtifact } from "@aztec/stdlib/abi"
import { computeSaltedInitializationHash } from "@aztec/stdlib/contract"
import type { NoirCompiledContract } from "@aztec/stdlib/noir"
import { createPublicClient, http, keccak256, concatHex, toBytes, toHex, type Hex } from "viem"
import {
  AccountServiceClient,
  AccountStorage,
  composeWireNameHash,
  createOxideL1Reader,
  deriveBootstrapKey,
  fetchSignupResolver,
  loadOxideManifestTuple,
  oxideEnvFromTuple,
  pubkeyToR1KeyArg,
  resolveTagViaRegistry,
  runOxideRegistration,
  type NameClaimResponse,
} from "@obsidion/front-core"
import { L1_CHAIN_ID } from "@obsidion/core/constants"
import type { ObsidionWallet, ObsidionAccount, AlphaAuthProvider } from "@obsidion/sdk"
import {
  Network,
  buildClaimSubscribePayload,
  computeIntentsOnlySignatureHash,
  padIntentHashes,
} from "@obsidion/sdk"
import claimFpcJson from "../../../../contracts/src/artifacts/target/claim_fpc/claim_fpc-ClaimFPC.json"
import accountJson from "../../../../contracts/src/artifacts/target/alpha_account/obsidion_alpha_account-ObsidionAccountAlpha.json"
import type { WebWalletConfig } from "../../config/env"
import { getAuthService } from "../../platform/auth/useAuthenticator"

export type ClaimStatus = "reserved" | "claimed" | "none"

export type EnterResult =
  | { entered: true; handle: string; address: string; account: ObsidionAccount }
  /** The passkey's predicted account has no Registry record — claim first. */
  | { entered: false; reason: "unclaimed" }
  /** Claim found; the plaintext tag is needed to name it (hash-only on-chain). */
  | { entered: false; reason: "confirm"; entered_claim: EnteredClaim; account: ObsidionAccount }

export type FpcStage = "deriving" | "signing" | "proving" | "submitting"

/** The recovered on-chain claim, pending a plaintext tag to name it. */
export interface EnteredClaim {
  nameHash: string
  address: string
  ensDomain: string
}

/**
 * Key material the L1 claim + FPC subscribe steps need, gathered after
 * `useAccount().createAccount` (or a recovery flow here) has committed the MSK.
 */
export interface OnboardingKeys {
  account: ObsidionAccount
  secretKey: Fr
  authProvider: AlphaAuthProvider
  /** 0x-prefixed 64-byte (x‖y) passkey R1 pubkey. */
  pubkeyHex: string
}

const KEY_ID_STORAGE = "webwallet.sandbox.attest-key-id"

/** Stable synthetic attest keyId — the sandbox account-service gate is a pass-through. */
function ensureKeyId(): string {
  let id = localStorage.getItem(KEY_ID_STORAGE)
  if (!id) {
    id = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("hex")
    localStorage.setItem(KEY_ID_STORAGE, id)
  }
  return id
}

function bigintTo32(value: bigint): Uint8Array {
  return toBytes(toHex(value, { size: 32 }))
}

function l1Client(config: WebWalletConfig) {
  return createPublicClient({ transport: http(config.l1RpcUrl) })
}

function oxideTuple(config: WebWalletConfig) {
  return loadOxideManifestTuple({
    manifestUrl: `${config.registryUrl}/oxide/sandbox.json`,
    version: config.oxideVersion,
    network: Network.SANDBOX,
  })
}

function l1ChainId(config: WebWalletConfig): number {
  return config.network === Network.MAINNET
    ? L1_CHAIN_ID.MAINNET
    : config.network === Network.TESTNET
      ? L1_CHAIN_ID.SEPOLIA
      : L1_CHAIN_ID.LOCAL
}

function pubkeyHexFrom(x: Buffer, y: Buffer): string {
  return `0x${Buffer.concat([x, y]).toString("hex")}`
}

/** Persist the account so a reload's `useAccount` mount can recover it. */
async function persistAccount(account: ObsidionAccount, credentialId: string, pubkey: string) {
  await AccountStorage.get().addWebauthnAccount(
    "Account 1",
    account.getCompleteAddress().toString(),
    { credentialId, pubkey, authenticatorType: "platform" },
  )
}

/**
 * Gather the key material the claim + FPC steps need. Call right after
 * `createAccount` — `getAuthService()` is the same singleton `useAccount` drove,
 * so the MSK / auth provider are already committed.
 */
export async function collectOnboardingKeys(account: ObsidionAccount): Promise<OnboardingKeys> {
  const auth = getAuthService()
  const secretKey = await auth.getSecretKey()
  const authProvider = await auth.getAuthProvider()
  if (!secretKey || !authProvider) {
    throw new Error("wallet is locked — cannot continue onboarding")
  }
  const [x, y] = await authProvider.getPubkeys()
  return { account, secretKey, authProvider, pubkeyHex: pubkeyHexFrom(x, y) }
}

/** Stub session until the backend X layer lands: the handle IS the claim input. */
export function signInWithX(prefillHandle?: string): { handle: string } {
  return { handle: (prefillHandle || `web${Date.now().toString(36)}`).toLowerCase() }
}

export async function getClaimStatus(handle: string, config: WebWalletConfig): Promise<ClaimStatus> {
  const resolution = await resolveTagViaRegistry(handle, {
    publicClient: l1Client(config),
    manifestUrl: `${config.registryUrl}/oxide/sandbox.json`,
    version: config.oxideVersion,
    network: Network.SANDBOX,
    chainId: L1_CHAIN_ID.LOCAL,
  })
  // Unclaimed names are reserved for whoever typed them; a claimed one (incl. a
  // stale-rollup record) routes to /enter, where the passkey proves ownership.
  return resolution.status === "notFound" ? "reserved" : "claimed"
}

/**
 * Reuse an EXISTING passkey to derive a stable account (one assertion recovers
 * the MSK) instead of minting a fresh credential — for returning users whose
 * on-chain claim is gone (e.g. a fresh sandbox). Persists + returns the account
 * so the caller seeds `useAccount`'s context and continues the claim.
 */
export async function reusePasskeyAccount(wallet: ObsidionWallet): Promise<OnboardingKeys> {
  const auth = getAuthService()
  const recovered = await auth.recoverPasskey()
  const secretKey = recovered.candidates.first
  if (!secretKey) throw new Error("the passkey returned no key material — cannot reuse it")
  await auth.commitSecret({ secretKey, authProvider: recovered.authProvider })

  const account = await wallet.createObsidionAccount(secretKey, recovered.authProvider)
  await auth.recordRecoveryMetadata({
    credentialId: recovered.credentialId,
    l2Address: account.getAddress().toString(),
    pubkey: recovered.pubkey,
    prfSlot: "first",
    isMskRoot: true,
    authenticatorType: recovered.authenticatorType,
  })
  await persistAccount(account, recovered.credentialId, recovered.pubkey)
  const [x, y] = await recovered.authProvider.getPubkeys()
  return { account, secretKey, authProvider: recovered.authProvider, pubkeyHex: pubkeyHexFrom(x, y) }
}

export async function claimTag(
  handle: string,
  keys: OnboardingKeys,
  config: WebWalletConfig,
): Promise<NameClaimResponse> {
  const tuple = await oxideTuple(config)
  const publicClient = l1Client(config)
  const resolver = await fetchSignupResolver(publicClient, tuple, Network.SANDBOX)
  const env = oxideEnvFromTuple(tuple, {
    resolver,
    l1ChainId: l1ChainId(config),
    accountFactory: tuple.accountFactory as Hex,
  })
  const result = await runOxideRegistration({
    tag: handle,
    env,
    masterSecret: keys.secretKey,
    l2Address: keys.account.getAddress().toString() as Hex,
    accountService: new AccountServiceClient(config.accountServiceUrl, { testMode: true }),
    attest: { ensureRegisteredKey: async () => ensureKeyId() },
    r1Key: pubkeyToR1KeyArg(keys.pubkeyHex),
    l1: createOxideL1Reader(publicClient),
  })
  if (result.status === "taken") throw new Error(`@${handle} is already taken`)
  if (!result.claim)
    throw new Error("registration resumed without claim artifacts — cannot subscribe")
  return result.claim
}

/** ClaimFPC `subscribe_with_name_claim` carrying the sponsored account-setup batch. */
export async function connectFpc(
  args: {
    wallet: ObsidionWallet
    handle: string
    keys: OnboardingKeys
    claim: NameClaimResponse
    config: WebWalletConfig
  },
  onStage: (stage: FpcStage) => void,
): Promise<void> {
  const { wallet, handle, keys, claim, config } = args
  onStage("deriving")

  const address = keys.account.getAddress()
  const tuple = await oxideTuple(config)

  // ClaimFPC address from the local registry (latest.json is a version pointer;
  // the versioned document holds the per-network addresses); artifact from the
  // compiled workspace JSON.
  const { version } = await fetch(`${config.registryUrl}/addresses/latest.json`).then((r) =>
    r.json(),
  )
  const registryFile = await fetch(`${config.registryUrl}/addresses/${version}.json`).then((r) =>
    r.json(),
  )
  const networkKey =
    config.network === Network.MAINNET
      ? "mainnet"
      : config.network === Network.TESTNET
        ? "testnet"
        : "sandbox"
  const fpcRecord: string | undefined = registryFile?.[version]?.claimFpc?.address?.[networkKey]
  if (!fpcRecord)
    throw new Error(`claimFpc has no ${networkKey} address — run sandbox:deploy-claim-fpc`)
  const fpcAddress = AztecAddress.fromString(fpcRecord)
  const fpcArtifact: ContractArtifact = loadContractArtifact(
    claimFpcJson as unknown as NoirCompiledContract,
  )
  const fpcInstance = await wallet.node.getContract(fpcAddress)
  if (!fpcInstance) throw new Error(`ClaimFPC not found on-chain at ${fpcAddress}`)
  await wallet.pxe.registerContract({ instance: fpcInstance, artifact: fpcArtifact })
  await wallet.pxe.registerContractClass(fpcArtifact)

  // The account's ByClass witness (fresh instance — the address is unknowable to the
  // whitelist, its class isn't).
  const userInstance = await wallet.pxe.getContractInstance(address)
  if (!userInstance) throw new Error("user account instance not registered in PXE")
  const accountWitness = {
    classId: userInstance.originalContractClassId,
    saltedInitializationHash: await computeSaltedInitializationHash(userInstance),
    publicKeys: userInstance.publicKeys.toNoirStruct() as never,
  }

  onStage("signing")
  // No execution intents — the batch is setup-only; ONE WebAuthn assertion over the
  // intents-only hash (all-zero padded) both enables the key and authorizes the batch.
  const combinedAuthWitness = await keys.authProvider.createAuthWit(
    await computeIntentsOnlySignatureHash([]),
  )
  const accountArtifact = loadContractArtifact(accountJson as unknown as NoirCompiledContract)
  const pub = Buffer.from(keys.pubkeyHex.replace(/^0x/, ""), "hex")
  const setupCall = (
    await Contract.at(address, accountArtifact, wallet).methods.entrypoint_setup_intents_only!(
      padIntentHashes([]),
      Array.from(pub.subarray(0, 32)),
      Array.from(pub.subarray(32, 64)),
    ).request()
  ).calls[0]!

  // The eligibility witness: the REAL NameClaim from account-service + the bootstrap
  // key's L2 binding signature (never leaves this device).
  const bootstrap = deriveBootstrapKey(keys.secretKey)
  const bootstrapPub = toBytes(bootstrap.publicKey) // 0x04 || x || y
  const bindingSig = await bootstrap.sign({
    hash: keccak256(
      concatHex([
        toHex(new TextEncoder().encode("OBSIDION_L2_BINDING_V1")),
        address.toString() as Hex,
      ]),
    ),
  })
  const nameHash = composeWireNameHash(handle, tuple.ensDomain!)

  const payload = await buildClaimSubscribePayload({
    fpcAddress,
    fpcArtifact,
    user: address,
    innerCalls: [setupCall],
    classWitnesses: [accountWitness],
    intentHashes: [],
    combinedAuthWitness,
    claim: {
      nameHash: toBytes(nameHash),
      nonce: bigintTo32(BigInt(claim.nonce)),
      deadline: bigintTo32(BigInt(claim.deadline)),
      claimSig: toBytes(claim.signature).slice(0, 64),
      bootstrapPubKeyX: bootstrapPub.slice(1, 33),
      bootstrapPubKeyY: bootstrapPub.slice(33, 65),
      bindingSig: toBytes(bindingSig).slice(0, 64),
    },
  })

  onStage("proving")
  await wallet.sendTx(payload, {
    from: NO_FROM,
    sendMessagesAs: address,
    additionalScopes: [fpcAddress, address],
  })
  onStage("submitting")
}

/**
 * Returning user, passkey-first: assert the passkey, re-derive the MSK, and
 * reverse-look the claim up on the L1 Registry (`users[predicted account]`).
 * A found claim re-registers the account and rebuilds the local records a
 * browser-data wipe destroyed. Only the tag's HASH lives on-chain, so the
 * plaintext still needs a source: a `handle` from the claim link / X session
 * enters directly when its hash matches; otherwise the caller confirms.
 */
export async function enterWithPasskey(
  wallet: ObsidionWallet,
  config: WebWalletConfig,
  handle?: string,
): Promise<EnterResult> {
  const auth = getAuthService()
  const tuple = await oxideTuple(config)
  const l1 = createOxideL1Reader(l1Client(config))

  const recovered = await auth.recoverPasskey(undefined, {
    // Single-assertion pubkey recovery: the candidate matching the r1 key
    // onboarding installed on the predicted OxideAccount is the credential's
    // key; any miss (unregistered account, rotated key, RPC hiccup) falls back
    // to the second-assertion path.
    selectPubkey: async (candidates, mskCandidate) => {
      try {
        const account = await l1.predictAccountAddress(
          tuple.accountFactory as Hex,
          deriveBootstrapKey(mskCandidate).address,
        )
        const onchain = new Set(
          (await l1.getAuthKeys(account)).map((k) =>
            (k.key.qx.slice(2) + k.key.qy.slice(2)).toLowerCase(),
          ),
        )
        const matches = candidates.filter((c) => onchain.has(Buffer.from(c).toString("hex")))
        return matches.length === 1 ? matches[0] : undefined
      } catch {
        return undefined
      }
    },
  })
  const msk = recovered.candidates.first
  if (!msk) throw new Error("the passkey returned no key material — cannot re-derive the account")

  // Reverse lookup: the MSK's bootstrap key CREATE2-predicts the OxideAccount,
  // and the Registry's `users[account]` record proves whether it claimed a tag —
  // ownership is by construction (only this passkey derives that account).
  const predicted = await l1.predictAccountAddress(
    tuple.accountFactory as Hex,
    deriveBootstrapKey(msk).address,
  )
  const user = await l1.getUser(tuple.registry as Hex, predicted)
  if (/^0x0+$/.test(user.nameHash)) return { entered: false, reason: "unclaimed" }

  await auth.commitSecret({ secretKey: msk, authProvider: recovered.authProvider })
  const account = await wallet.createObsidionAccount(msk, recovered.authProvider)
  const address = account.getAddress().toString()
  await auth.recordRecoveryMetadata({
    credentialId: recovered.credentialId,
    l2Address: address,
    pubkey: recovered.pubkey,
    prfSlot: "first",
    isMskRoot: true,
    authenticatorType: recovered.authenticatorType,
  })
  await persistAccount(account, recovered.credentialId, recovered.pubkey)
  const entered_claim: EnteredClaim = {
    nameHash: user.nameHash.toLowerCase(),
    address,
    ensDomain: tuple.ensDomain!,
  }
  // Naming the claim: the caller-supplied handle (claim link / X session),
  // verified against the on-chain nameHash — a wrong one confirms manually.
  if (handle && tagMatches(entered_claim, handle)) {
    return { entered: true, handle, address, account }
  }
  return { entered: false, reason: "confirm", entered_claim, account }
}

export function tagMatches(entered: EnteredClaim, handle: string): boolean {
  return composeWireNameHash(handle, entered.ensDomain).toLowerCase() === entered.nameHash
}

export function confirmTag(entered: EnteredClaim, handle: string): { handle: string; address: string } {
  if (!tagMatches(entered, handle)) throw new Error(`@${handle} is not the tag this passkey claimed`)
  return { handle, address: entered.address }
}
