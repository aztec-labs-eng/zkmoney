/**
 * The DIRECT-paylink rail on the REAL (oxide/asserted) token: ClaimFPC-
 * sponsored, TEE-attested creation and claiming of per-link escrows, links
 * self-contained in the URL fragment. Both legs ride
 * `buildSponsoredTeeOperation` (single sim; the staged finalizer runs the TEE
 * signing pipeline and appends `publish_da`), with the enclave reached
 * through the same-origin `/svc/enclave` proxy.
 *
 * Funding on sandbox comes through the bridge's stored-unclaimed-deposit
 * rail (`pnpm sandbox:fund-asserted` → STORE PARAMS → `webwallet.pendingDeposits`
 * in localStorage): `create` redeems pending deposits with the free
 * `store_unclaimed_deposit` utility sim, and the deposit is claimed lazily by
 * the same tx that funds the link.
 */
import { Fr } from "@aztec/aztec.js/fields"
import { NO_FROM } from "@aztec/aztec.js/account"
import { Contract } from "@aztec/aztec.js/contracts"
import { computeAuthWitMessageHash } from "@aztec/aztec.js/authorization"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { loadContractArtifact, type ContractArtifact } from "@aztec/stdlib/abi"
import type { NoirCompiledContract } from "@aztec/stdlib/noir"
import { TxHash } from "@aztec/stdlib/tx"
import {
  computeContractAddressFromInstance,
  computeSaltedInitializationHash,
  getContractClassFromArtifact,
  getContractInstanceFromInstantiationParams,
  type ContractInstanceWithAddress,
} from "@aztec/stdlib/contract"
import { createPublicClient, http, type Hex } from "viem"
import { extractOxideEnvTuple } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  buildClaimSponsorPayload,
  buildOperationCall,
  buildSponsoredTeeOperation,
  computeIntentsOnlySignatureHash,
  decodePaylinkInline,
  derivePaylinkKeys,
  encodePaylinkInline,
  loadTeeSigner,
  makePaylinkSpendMetadataResolver,
  padIntentHashes,
  reconstructPaylinkPublicKeys,
  registerPaylinkContractWithKeys,
  type ObsidionWallet,
  type PaylinkParams,
  type TeeSigner,
} from "@obsidion/sdk"
import { ContractService } from "@obsidion/sdk"
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import paylinkJson from "../../../../contracts/src/artifacts/target/paylink_direct/paylink_direct-PaylinkDirect.json"
import claimFpcJson from "../../../../contracts/src/artifacts/target/claim_fpc/claim_fpc-ClaimFPC.json"
import accountJson from "../../../../contracts/src/artifacts/target/alpha_account/obsidion_alpha_account-ObsidionAccountAlpha.json"
import { loadConfig } from "../../config/env"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { loadWalletIdentity } from "../identity/walletIdentity"
import type { CreateStage, PaylinkGateway, PaymentLink } from "./gateway"

const DECIMALS = 18n
const CLAIM_WINDOW_SECONDS = 30n * 86400n
const PENDING_DEPOSITS_KEY = "webwallet.pendingDeposits"

function toWei(display: string): bigint {
  const [whole, frac = ""] = display.split(".")
  return BigInt((whole || "0") + frac.padEnd(Number(DECIMALS), "0").slice(0, Number(DECIMALS)))
}

function toDisplay(wei: bigint): string {
  const unit = 10n ** DECIMALS
  const cents = (wei * 100n) / unit
  return `${cents / 100n}.${(cents % 100n).toString().padStart(2, "0")}`
}

/** Per-chain-day sponsor tx index — the FPC nullifies (user, date, txIndex). */
function nextTxIndex(date: number): number {
  const key = `webwallet.fpc.txindex.${date}`
  const n = Number(localStorage.getItem(key) ?? "0")
  localStorage.setItem(key, String(n + 1))
  return n
}

interface PendingDeposit {
  leafIndex: string
  amount: string
  recipient: string
  messageSecret: string
}

export function createPaylinkGateway(
  getWalletNow: () => ObsidionWallet | undefined,
): PaylinkGateway {
  return new RealPaylinkGateway(getWalletNow)
}

export class RealPaylinkGateway implements PaylinkGateway {
  private readonly config = loadConfig()
  private readonly paylinkArtifact: ContractArtifact = loadContractArtifact(
    paylinkJson as unknown as NoirCompiledContract,
  )
  private teeSigner?: TeeSigner

  constructor(private readonly getWalletNow: () => ObsidionWallet | undefined) {}

  private async getWallet(timeoutMs = 240_000): Promise<ObsidionWallet> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const wallet = this.getWalletNow()
      if (wallet) return wallet
      await new Promise((r) => setTimeout(r, 500))
    }
    throw new Error("PXE did not become ready in time")
  }

  private async oxideTuple(): Promise<OxideEnvTuple> {
    const res = await fetch(`${this.config.registryUrl}/oxide/sandbox.json`)
    if (!res.ok) throw new Error(`oxide manifest fetch failed: ${res.status}`)
    return extractOxideEnvTuple(await res.json(), this.config.oxideVersion).tuple
  }

  private async registryDoc(): Promise<Record<string, any>> {
    const { version } = await fetch(`${this.config.registryUrl}/addresses/latest.json`).then((r) =>
      r.json(),
    )
    const file = await fetch(`${this.config.registryUrl}/addresses/${version}.json`).then((r) =>
      r.json(),
    )
    return file?.[version] ?? {}
  }

  /** The active account, re-derived from the unlocked session keys. */
  private async activeAccount(wallet: ObsidionWallet) {
    const auth = getAuthService()
    const msk = await auth.getSecretKey()
    const authProvider = await auth.getAuthProvider()
    if (!msk || !authProvider) {
      throw new Error("wallet is locked — enter with your passkey before using payment links")
    }
    const account = await wallet.createObsidionAccount(msk, authProvider)
    return { account, authProvider }
  }

  private async fpcAddress(doc: Record<string, any>): Promise<AztecAddress> {
    const addr = doc?.claimFpc?.address?.sandbox
    if (!addr) throw new Error("claimFpc has no sandbox address — run sandbox:deploy-claim-fpc")
    return AztecAddress.fromString(addr)
  }

  private async registerFpc(wallet: ObsidionWallet, fpc: AztecAddress): Promise<ContractArtifact> {
    const artifact = loadContractArtifact(claimFpcJson as unknown as NoirCompiledContract)
    const instance = await wallet.node.getContract(fpc)
    if (!instance) throw new Error(`ClaimFPC not found on-chain at ${fpc}`)
    await wallet.pxe.registerContract({ instance, artifact })
    return artifact
  }

  /**
   * The REAL token: oxide's l2Token IS the assertedToken (same deployment).
   * Artifact via the app's ContractService — the deployed instance matches
   * the pinned EXPECTED_TOKEN_CLASS_ID, not a local workspace rebuild.
   */
  private async registerToken(wallet: ObsidionWallet, doc: Record<string, any>): Promise<Contract> {
    const addr = doc?.assertedToken?.address?.sandbox
    if (!addr) throw new Error("assertedToken has no sandbox address — run run:deploy")
    const tokenAddress = AztecAddress.fromString(addr)
    const artifact = await ContractService.getInstance().getArtifactForContract(
      DEFAULT_CONTRACTS.assertedToken,
    )
    const instance = await wallet.node.getContract(tokenAddress)
    if (!instance) throw new Error(`assertedToken not found on-chain at ${addr}`)
    await wallet.pxe.registerContract({ instance, artifact })
    return Contract.at(tokenAddress, artifact, wallet)
  }

  /** TEE co-signer: the sandbox enclave, reached same-origin via the vite proxy. */
  private async getTeeSigner(tuple: OxideEnvTuple): Promise<TeeSigner> {
    if (this.teeSigner) return this.teeSigner
    const viemClient = createPublicClient({ transport: http(this.config.l1RpcUrl) })
    // The tee-proxy serves the RPC at POST /rpc (everything else 404s).
    this.teeSigner = await loadTeeSigner(
      `${this.config.enclaveUrl}/rpc`,
      tuple.portal as Hex,
      viemClient as never,
    )
    return this.teeSigner
  }

  /**
   * Redeem funding deposits parked in localStorage (STORE PARAMS from
   * `pnpm sandbox:fund-asserted`): `store_unclaimed_deposit` is a free
   * utility sim in THIS PXE; the next transfer claims the deposit lazily.
   */
  private async redeemPendingDeposits(
    wallet: ObsidionWallet,
    token: Contract,
    user: AztecAddress,
  ): Promise<void> {
    let pending: PendingDeposit[]
    try {
      pending = JSON.parse(localStorage.getItem(PENDING_DEPOSITS_KEY) ?? "[]")
    } catch {
      return
    }
    if (!Array.isArray(pending) || pending.length === 0) return
    const remaining: PendingDeposit[] = []
    for (const dep of pending) {
      try {
        await token.methods.store_unclaimed_deposit!(
          new Fr(BigInt(dep.leafIndex)),
          BigInt(dep.amount),
          AztecAddress.fromString(dep.recipient),
          { message_secret: Fr.fromHexString(dep.messageSecret) },
        ).simulate({ from: user })
        console.log(`[paylink] redeemed pending deposit at leaf ${dep.leafIndex}`)
      } catch (e) {
        // Not settled yet or already claimed — keep unsettled ones for retry.
        const msg = e instanceof Error ? e.message : String(e)
        if (!/already|dedup/i.test(msg)) remaining.push(dep)
        console.warn(
          `[paylink] pending deposit ${dep.leafIndex} not redeemed: ${msg.slice(0, 120)}`,
        )
      }
    }
    localStorage.setItem(PENDING_DEPOSITS_KEY, JSON.stringify(remaining))
  }

  private async chainDateInt(wallet: ObsidionWallet): Promise<number> {
    const block = await wallet.node.getBlock("latest" as never)
    if (!block) throw new Error("no L2 block — is the sandbox running?")
    const d = new Date(Number((block as { timestamp: bigint }).timestamp) * 1000)
    return d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate()
  }

  private async accountWitness(wallet: ObsidionWallet, user: AztecAddress) {
    const instance = await wallet.pxe.getContractInstance(user)
    if (!instance) throw new Error("user account instance not registered in PXE")
    return {
      classId: instance.originalContractClassId,
      saltedInitializationHash: await computeSaltedInitializationHash(instance),
      publicKeys: instance.publicKeys.toNoirStruct() as never,
    }
  }

  private async paylinkWitness(instance: ContractInstanceWithAddress) {
    return {
      classId: instance.originalContractClassId,
      saltedInitializationHash: await computeSaltedInitializationHash(instance),
      publicKeys: instance.publicKeys.toNoirStruct() as never,
    }
  }

  async create(amount: string, onStage: (stage: CreateStage) => void): Promise<PaymentLink> {
    onStage("building")
    const wallet = await this.getWallet()

    // Sign in ONE ceremony from a locked start: the auth provider (identity
    // map — no MSK), the account address (stored identity) and chain id/version
    // (node) are enough to build the intent; the signing assertion's PRF then
    // commits the MSK (WebAlphaAuthService.absorbPrf), and the MSK-derived
    // account is built afterwards.
    const authProvider = await getAuthService().getAuthProvider()
    if (!authProvider) {
      throw new Error("wallet is locked — enter with your passkey before using payment links")
    }
    const identity = loadWalletIdentity()
    if (!identity) throw new Error("no wallet identity — claim or enter first")
    const user = AztecAddress.fromString(identity.address)
    const nodeInfo = await wallet.node.getNodeInfo()
    const chainId = new Fr(nodeInfo.l1ChainId)
    const version = new Fr(nodeInfo.rollupVersion)

    const [doc, tuple] = await Promise.all([this.registryDoc(), this.oxideTuple()])
    const fpc = await this.fpcAddress(doc)
    const [fpcArtifact, token, signer] = await Promise.all([
      this.registerFpc(wallet, fpc),
      this.registerToken(wallet, doc),
      this.getTeeSigner(tuple),
    ])

    const wei = toWei(amount)
    const block = await wallet.node.getBlock("latest" as never)
    const until = (block as { timestamp: bigint }).timestamp + CLAIM_WINDOW_SECONDS

    // Counterfactual escrow: fixed salt/deployer so the link fragment alone
    // reconstructs the address (mirrors PaylinkService.registerPaylinkContract).
    const paylinkKeys = await derivePaylinkKeys()
    const depositArgs = [wei, 0n, until, token.address, user]
    const instance = await getContractInstanceFromInstantiationParams(this.paylinkArtifact, {
      constructorArgs: depositArgs,
      constructorArtifact: "deposit",
      salt: new Fr(0n),
      publicKeys: paylinkKeys.publicKeys,
    })
    await registerPaylinkContractWithKeys({
      wallet,
      instance,
      artifact: this.paylinkArtifact,
      keyMaterial: paylinkKeys,
    })
    // Oxide-token notes are discovered ONLY via sender tags, and the deposit
    // tags them sender = the escrow (`set_sender_for_tags`).
    await wallet.pxe.registerSender(instance.address)

    const escrow = Contract.at(instance.address, this.paylinkArtifact, wallet)

    // The escrow pulls the funding from the user (deposit's explicit sender);
    // one passkey signature covers the pull intent AND unlocks the session.
    const pull = token.methods.transfer_private_to_private!(user, instance.address, wei, 0)
    const intentHash = await computeAuthWitMessageHash(
      { caller: instance.address, action: pull },
      { chainId, version },
    )
    onStage("signing")
    const combinedWitness = await authProvider.createAuthWit(
      await computeIntentsOnlySignatureHash([intentHash]),
    )

    // The signing assertion committed the MSK — build the account for the rest.
    const { account } = await this.activeAccount(wallet)
    if (!account.getAddress().equals(user)) {
      throw new Error("unlocked account ≠ stored identity — re-enter with your passkey")
    }
    await this.redeemPendingDeposits(wallet, token, user)

    const accountArtifact = loadContractArtifact(accountJson as unknown as NoirCompiledContract)
    const authCall = (
      await Contract.at(user, accountArtifact, wallet).methods.authorize_intents!(
        padIntentHashes([intentHash]),
      ).request()
    ).calls[0]!

    const date = await this.chainDateInt(wallet)
    const op = await buildSponsoredTeeOperation(
      { wallet, node: wallet.node as never },
      {
        fpcAddress: fpc,
        fpcArtifact,
        user,
        tokenContract: token,
        signer,
        operations: [
          {
            kind: "outerCall",
            interaction: escrow.methods.deposit!(...depositArgs),
            additionalScopes: [instance.address],
          },
        ],
        buildOperationCall,
        resolveSpendMetadata: await account.makeSpendMetadataResolver(),
        operationClassWitnesses: [await this.paylinkWitness(instance)],
        accountCall: {
          call: authCall,
          classWitness: await this.accountWitness(wallet, user),
        },
        intentHashes: [intentHash],
        combinedAuthWitness: combinedWitness,
        date,
        txIndex: nextTxIndex(date),
      },
    )

    onStage("proving")
    const sent = await wallet.sendTx(op.payload, {
      from: NO_FROM,
      sendMessagesAs: user,
      additionalScopes: [fpc, user, ...op.sendOpts.additionalScopes],
      finalize: op.sendOpts.finalize,
    })
    onStage("submitting")

    const txHash = (
      sent as { receipt?: { txHash?: { toString(): string } } }
    ).receipt?.txHash?.toString()
    if (!txHash) throw new Error("send returned no tx hash for the link payload")
    const fragment = encodePaylinkInline({
      secret: paylinkKeys.secretKey,
      initHash: instance.initializationHash,
      txHash,
      paylinkType: "paylinkDirect",
      amount: wei,
      taggingPublicKey: paylinkKeys.publicKeys.masterTaggingPublicKey,
    })
    return {
      id: instance.address.toString().slice(2, 10),
      url: `${location.origin}/link#${fragment}`,
      fragment,
      amount: toDisplay(wei),
      status: "unclaimed",
      createdAt: Date.now(),
    }
  }

  /** Rebuild the escrow instance from a decoded link and register it in the PXE. */
  private async reconstruct(wallet: ObsidionWallet, params: PaylinkParams) {
    const publicKeys = await reconstructPaylinkPublicKeys(params.secret, params.taggingPublicKey)
    const classId = (await getContractClassFromArtifact(this.paylinkArtifact)).id
    const preInstance = {
      currentContractClassId: classId,
      originalContractClassId: classId,
      initializationHash: params.initHash,
      publicKeys,
      salt: new Fr(0n),
      deployer: AztecAddress.ZERO,
      version: 1 as const,
    }
    const address = await computeContractAddressFromInstance(preInstance)
    const instance: ContractInstanceWithAddress = { ...preInstance, address }
    await registerPaylinkContractWithKeys({
      wallet,
      instance,
      artifact: this.paylinkArtifact,
      keyMaterial: { secretKey: params.secret, publicKeys },
    })
    await wallet.pxe.registerSender(instance.address)
    return instance
  }

  async view(fragment: string): Promise<PaymentLink> {
    const params = decodePaylinkInline(fragment)
    const link: PaymentLink = {
      id: fragment.slice(0, 8),
      url: `${location.origin}/link#${fragment}`,
      fragment,
      amount: toDisplay(params.amount),
      status: "unclaimed",
      createdAt: 0,
    }
    // Status = can the escrow's note still be viewed (nullified on claim).
    try {
      const wallet = await this.getWallet(10_000)
      const identity = await this.activeAccount(wallet).catch(() => undefined)
      if (!identity) return link
      const instance = await this.reconstruct(wallet, params)
      const escrow = Contract.at(instance.address, this.paylinkArtifact, wallet)
      await escrow.methods.sync_note!().simulate({
        from: identity.account.getAddress(),
        additionalScopes: [instance.address],
      } as never)
      return link
    } catch {
      return { ...link, status: "claimed" }
    }
  }

  async claim(fragment: string, onStage: (stage: CreateStage) => void): Promise<void> {
    onStage("building")
    const params = decodePaylinkInline(fragment)
    const wallet = await this.getWallet()

    // One-ceremony sign from a locked start (see create()): auth provider +
    // stored address + node chain id/version build the intent; the signing
    // assertion's PRF commits the MSK, then the account is built.
    const authProvider = await getAuthService().getAuthProvider()
    if (!authProvider) {
      throw new Error("wallet is locked — enter with your passkey before using payment links")
    }
    const identity = loadWalletIdentity()
    if (!identity) throw new Error("no wallet identity — claim or enter first")
    const user = AztecAddress.fromString(identity.address)
    const nodeInfo = await wallet.node.getNodeInfo()
    const chainId = new Fr(nodeInfo.l1ChainId)
    const version = new Fr(nodeInfo.rollupVersion)

    const [doc, tuple] = await Promise.all([this.registryDoc(), this.oxideTuple()])
    const fpc = await this.fpcAddress(doc)
    const [fpcArtifact, token, signer] = await Promise.all([
      this.registerFpc(wallet, fpc),
      this.registerToken(wallet, doc),
      this.getTeeSigner(tuple),
    ])

    const instance = await this.reconstruct(wallet, params)
    const escrow = Contract.at(instance.address, this.paylinkArtifact, wallet)
    const claimInteraction = escrow.methods.claim!(user, Fr.random())

    // The claim is authorized BY the recipient: msg_sender is the FPC, so the
    // escrow consumes the recipient's authwit — one passkey signature over the
    // claim intent (a unique non-empty set; an empty-intents authorization
    // would collide with onboarding's setup-only batch).
    const claimIntentHash = await computeAuthWitMessageHash(
      { caller: fpc, action: claimInteraction },
      { chainId, version },
    )
    onStage("signing")
    const combinedWitness = await authProvider.createAuthWit(
      await computeIntentsOnlySignatureHash([claimIntentHash]),
    )

    // The signing assertion committed the MSK — build the account (registers
    // `user` in the PXE for the account witness below).
    const { account } = await this.activeAccount(wallet)
    if (!account.getAddress().equals(user)) {
      throw new Error("unlocked account ≠ stored identity — re-enter with your passkey")
    }

    const accountArtifact = loadContractArtifact(accountJson as unknown as NoirCompiledContract)
    const authCall = (
      await Contract.at(user, accountArtifact, wallet).methods.authorize_intents!(
        padIntentHashes([claimIntentHash]),
      ).request()
    ).calls[0]!

    const date = await this.chainDateInt(wallet)
    const op = await buildSponsoredTeeOperation(
      { wallet, node: wallet.node as never },
      {
        fpcAddress: fpc,
        fpcArtifact,
        user,
        tokenContract: token,
        signer,
        operations: [
          {
            kind: "outerCall",
            interaction: claimInteraction,
            additionalScopes: [instance.address],
          },
        ],
        buildOperationCall,
        resolveSpendMetadata: makePaylinkSpendMetadataResolver(
          instance,
          TxHash.fromString(params.txHash),
          { secretKey: params.secret, publicKeys: instance.publicKeys },
        ),
        operationClassWitnesses: [await this.paylinkWitness(instance)],
        accountCall: {
          call: authCall,
          classWitness: await this.accountWitness(wallet, user),
        },
        intentHashes: [claimIntentHash],
        combinedAuthWitness: combinedWitness,
        date,
        txIndex: nextTxIndex(date),
      },
    )

    onStage("proving")
    await wallet.sendTx(op.payload, {
      from: NO_FROM,
      sendMessagesAs: user,
      additionalScopes: [fpc, user, ...op.sendOpts.additionalScopes],
      finalize: op.sendOpts.finalize,
    })
    onStage("submitting")
  }
}
