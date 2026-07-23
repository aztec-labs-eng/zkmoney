/**
 * The real onboarding gateway against the local sandbox stack: passkey PRF account
 * creation (WebAlphaAuthService), the gasless L1 NameClaim (front-core's
 * runOxideRegistration → account-service in test mode), and the ClaimFPC-sponsored
 * account setup with real in-browser WASM proving.
 *
 * The X session is the one stub: the backend X-session layer is a parallel
 * deliverable (docs/01 §3), and account-service's sandbox IS_TEST_MODE gate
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
import { loadConfig } from "../../config/env"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import type { ClaimStatus, EnterResult, FpcStage, OnboardingGateway, XSession } from "./gateway"

const KEY_ID_STORAGE = "webwallet.sandbox.attest-key-id"

export function createOnboardingGateway(
  getWalletNow: () => ObsidionWallet | undefined,
): OnboardingGateway {
  return new RealOnboardingGateway(getWalletNow)
}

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

export class RealOnboardingGateway implements OnboardingGateway {
  private readonly config = loadConfig()
  private created?: {
    secretKey: Fr
    pubkeyHex: string
    authProvider: AlphaAuthProvider
    account: ObsidionAccount
  }
  private claim?: NameClaimResponse
  private handle?: string
  private entered?: { nameHash: string; address: string; ensDomain: string }

  constructor(private readonly getWalletNow: () => ObsidionWallet | undefined) {}

  /** PXE boots in parallel with the wizard; block only when a step actually needs the wallet. */
  private async getWallet(timeoutMs = 240_000): Promise<ObsidionWallet> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const wallet = this.getWalletNow()
      if (wallet) return wallet
      await new Promise((r) => setTimeout(r, 500))
    }
    throw new Error("PXE did not become ready in time")
  }

  private oxideTuple() {
    return loadOxideManifestTuple({
      manifestUrl: `${this.config.registryUrl}/oxide/sandbox.json`,
      version: this.config.oxideVersion,
      network: Network.SANDBOX,
    })
  }

  private l1Client() {
    return createPublicClient({ transport: http(this.config.l1RpcUrl) })
  }

  async signInWithX(prefillHandle?: string): Promise<XSession> {
    // Stub session until the backend X layer lands: the handle IS the claim input.
    this.handle = (prefillHandle || `web${Date.now().toString(36)}`).toLowerCase()
    return { handle: this.handle }
  }

  async getClaimStatus(handle: string): Promise<ClaimStatus> {
    const resolution = await resolveTagViaRegistry(handle, {
      publicClient: this.l1Client(),
      manifestUrl: `${this.config.registryUrl}/oxide/sandbox.json`,
      version: this.config.oxideVersion,
      network: Network.SANDBOX,
      chainId: L1_CHAIN_ID.LOCAL,
    })
    // Unclaimed names are reserved for whoever typed them; a claimed one (incl. a
    // stale-rollup record) routes to /enter, where the passkey proves ownership.
    return resolution.status === "notFound" ? "reserved" : "claimed"
  }

  async createPasskeyAccount(handle: string): Promise<{ address: string }> {
    const auth = getAuthService()
    console.log("[onboarding] passkey ceremony…")
    const created = await auth.createPasskey(handle)
    await auth.commitSecret({ secretKey: created.secretKey, authProvider: created.authProvider })

    console.log("[onboarding] waiting for PXE…")
    const wallet = await this.getWallet()
    console.log("[onboarding] creating L2 account…")
    const account = await wallet.createObsidionAccount(created.secretKey, created.authProvider)
    await auth.recordRecoveryMetadata({
      credentialId: created.credentialId,
      l2Address: account.getAddress().toString(),
      pubkey: created.pubkey,
      prfSlot: created.prfSlot,
      isMskRoot: true,
      authenticatorType: created.authenticatorType,
    })
    this.created = {
      secretKey: created.secretKey,
      pubkeyHex: created.pubkey,
      authProvider: created.authProvider,
      account,
    }
    return { address: account.getAddress().toString() }
  }

  async reusePasskeyAccount(): Promise<{ address: string }> {
    const auth = getAuthService()
    console.log("[onboarding] reusing existing passkey…")
    // Assert the existing credential (discoverable when no local record) and
    // re-derive the MSK — no new credential. Same passkey → same derived
    // account, so the identity is stable across chain wipes.
    const recovered = await auth.recoverPasskey()
    const secretKey = recovered.candidates.first
    if (!secretKey) throw new Error("the passkey returned no key material — cannot reuse it")
    await auth.commitSecret({ secretKey, authProvider: recovered.authProvider })

    const wallet = await this.getWallet()
    const account = await wallet.createObsidionAccount(secretKey, recovered.authProvider)
    await auth.recordRecoveryMetadata({
      credentialId: recovered.credentialId,
      l2Address: account.getAddress().toString(),
      pubkey: recovered.pubkey,
      prfSlot: "first",
      isMskRoot: true,
      authenticatorType: recovered.authenticatorType,
    })
    this.created = {
      secretKey,
      pubkeyHex: recovered.pubkey,
      authProvider: recovered.authProvider,
      account,
    }
    return { address: account.getAddress().toString() }
  }

  async enterWithPasskey(handle?: string): Promise<EnterResult> {
    const auth = getAuthService()
    const tuple = await this.oxideTuple()
    const l1 = createOxideL1Reader(this.l1Client())

    console.log("[enter] asserting passkey…")
    const recovered = await auth.recoverPasskey(undefined, {
      // Single-assertion pubkey recovery: the candidate matching the r1 key
      // onboarding installed on the predicted OxideAccount is the credential's
      // key; any miss (unregistered account, rotated key, RPC hiccup) falls
      // back to the second-assertion path.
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
    // TODO(oxide-v5): if the announced NameClaim event carries the raw name (push
    // for that — a hash-only event doesn't help), auto-fill the confirm step from
    // logs and delete it.
    console.log("[enter] looking the claim up on L1…")
    const predicted = await l1.predictAccountAddress(
      tuple.accountFactory as Hex,
      deriveBootstrapKey(msk).address,
    )
    const user = await l1.getUser(tuple.registry as Hex, predicted)
    if (/^0x0+$/.test(user.nameHash)) return { entered: false, reason: "unclaimed" }

    await auth.commitSecret({ secretKey: msk, authProvider: recovered.authProvider })
    console.log("[enter] re-registering L2 account…")
    const wallet = await this.getWallet()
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
    this.entered = { nameHash: user.nameHash.toLowerCase(), address, ensDomain: tuple.ensDomain! }
    // Naming the claim: the caller-supplied handle (claim link / X session),
    // verified against the on-chain nameHash — a wrong one falls through to the
    // typed-confirm step.
    if (handle && this.tagMatches(handle)) return { entered: true, handle, address }
    return { entered: false, reason: "confirm" }
  }

  private tagMatches(handle: string): boolean {
    if (!this.entered) return false
    return (
      composeWireNameHash(handle, this.entered.ensDomain).toLowerCase() === this.entered.nameHash
    )
  }

  async confirmTag(handle: string): Promise<{ handle: string; address: string }> {
    if (!this.entered) throw new Error("assert the passkey first")
    if (!this.tagMatches(handle)) throw new Error(`@${handle} is not the tag this passkey claimed`)
    return { handle, address: this.entered.address }
  }

  async claimTag(handle: string): Promise<void> {
    if (!this.created) throw new Error("create the passkey account first")
    console.log("[onboarding] resolving oxide env…")
    const tuple = await this.oxideTuple()
    const publicClient = this.l1Client()
    const resolver = await fetchSignupResolver(publicClient, tuple, Network.SANDBOX)
    const env = oxideEnvFromTuple(tuple, {
      resolver,
      l1ChainId:
        this.config.network === Network.MAINNET
          ? L1_CHAIN_ID.MAINNET
          : this.config.network === Network.TESTNET
          ? L1_CHAIN_ID.SEPOLIA
          : L1_CHAIN_ID.LOCAL,
      accountFactory: tuple.accountFactory as Hex,
    })

    console.log("[onboarding] running L1 registration…")
    const result = await runOxideRegistration({
      tag: handle,
      env,
      masterSecret: this.created.secretKey,
      l2Address: this.created.account.getAddress().toString() as Hex,
      accountService: new AccountServiceClient(this.config.accountServiceUrl, { testMode: true }),
      attest: { ensureRegisteredKey: async () => ensureKeyId() },
      r1Key: pubkeyToR1KeyArg(this.created.pubkeyHex),
      l1: createOxideL1Reader(publicClient),
    })
    if (result.status === "taken") throw new Error(`@${handle} is already taken`)
    if (!result.claim)
      throw new Error("registration resumed without claim artifacts — cannot subscribe")
    this.claim = result.claim
    this.handle = handle
  }

  async submitEmail(_email: string): Promise<void> {
    // Email capture rides the waitlist backend — not wired on sandbox.
  }

  async connectFpc(handle: string, onStage: (stage: FpcStage) => void): Promise<void> {
    if (!this.created || !this.claim) throw new Error("claim the tag first")
    onStage("deriving")

    const wallet = await this.getWallet()
    const account = this.created.account
    const address = account.getAddress()
    const tuple = await this.oxideTuple()

    // ClaimFPC address from the local registry (latest.json is a version pointer;
    // the versioned document holds the per-network addresses); artifact from the
    // compiled workspace JSON.
    const { version } = await fetch(`${this.config.registryUrl}/addresses/latest.json`).then((r) =>
      r.json(),
    )
    const registryFile = await fetch(`${this.config.registryUrl}/addresses/${version}.json`).then(
      (r) => r.json(),
    )
    const networkKey =
      this.config.network === Network.MAINNET
        ? "mainnet"
        : this.config.network === Network.TESTNET
        ? "testnet"
        : "sandbox"
    const fpcRecord: string | undefined = registryFile?.[version]?.claimFpc?.address?.[networkKey]
    if (!fpcRecord)
      throw new Error(`claimFpc has no ${networkKey} address — run sandbox:deploy-claim-fpc`)
    const fpcAddress = AztecAddress.fromString(fpcRecord)
    const fpcArtifact: ContractArtifact = loadContractArtifact(
      claimFpcJson as unknown as NoirCompiledContract,
    )
    console.log("[onboarding] registering ClaimFPC in PXE…")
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
    console.log("[onboarding] signing intents-only hash…")
    // No execution intents — the batch is setup-only; ONE WebAuthn assertion over the
    // intents-only hash (all-zero padded) both enables the key and authorizes the batch.
    const combinedAuthWitness = await this.created.authProvider.createAuthWit(
      await computeIntentsOnlySignatureHash([]),
    )
    const accountArtifact = loadContractArtifact(accountJson as unknown as NoirCompiledContract)
    const pub = Buffer.from(this.created.pubkeyHex.replace(/^0x/, ""), "hex")
    const setupCall = (
      await Contract.at(address, accountArtifact, wallet).methods.entrypoint_setup_intents_only!(
        padIntentHashes([]),
        Array.from(pub.subarray(0, 32)),
        Array.from(pub.subarray(32, 64)),
      ).request()
    ).calls[0]!

    // The eligibility witness: the REAL NameClaim from account-service + the bootstrap
    // key's L2 binding signature (never leaves this device).
    console.log("[onboarding] building claim witness…")
    const bootstrap = deriveBootstrapKey(this.created.secretKey)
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
        nonce: bigintTo32(BigInt(this.claim.nonce)),
        deadline: bigintTo32(BigInt(this.claim.deadline)),
        claimSig: toBytes(this.claim.signature).slice(0, 64),
        bootstrapPubKeyX: bootstrapPub.slice(1, 33),
        bootstrapPubKeyY: bootstrapPub.slice(33, 65),
        bindingSig: toBytes(bindingSig).slice(0, 64),
      },
    })

    onStage("proving")
    console.log("[onboarding] sendTx (simulate + prove + send)…")
    await wallet.sendTx(payload, {
      from: NO_FROM,
      sendMessagesAs: address,
      additionalScopes: [fpcAddress, address],
    })
    console.log("[onboarding] sponsored setup tx landed")
    onStage("submitting")
  }
}
