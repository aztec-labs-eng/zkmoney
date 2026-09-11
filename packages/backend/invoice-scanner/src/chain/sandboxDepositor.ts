/**
 * The escrow depositor on a local Aztec sandbox.
 *
 * One Schnorr account funds every escrow this service opens, and this module is the chain the pay
 * router sends `PaylinkInvoice.deposit_with_invoice` to, with the invoice's proof and an operator's
 * admission of its DKIM key. Composition-root code: it reads the served sandbox config profile for
 * the node, the contracts and the oxide manifest, boots a backend wallet, and runs the deposit
 * through the shipped `PaylinkService`.
 *
 * Funding arrives through the bridge's stored-unclaimed-deposit rail: `scripts/fundSandboxDepositor.ts`
 * lands an L1 deposit and parks its STORE PARAMS under the data directory; boot stores them into
 * the PXE, and the first escrow claims the deposit lazily inside its own tx.
 *
 * The same account is the bank route's funding chain: `TokenService.exitToL1Private` burns towards
 * the deposit address Bridge named, sized so the L1 recipient lands the exact amount after the
 * portal's flat processor tip and FPC funding cut. Release on L1 is oxide's relayer's job; this
 * module only watches `$isWithdrawalSpent` and the recipient's balance.
 *
 * Sandbox only. The key is a published constant and the fee payer is the drainable SponsorFPC.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { waitForTx } from "@aztec/aztec.js/node"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import {
  computePartialAddress,
  getContractInstanceFromInstantiationParams,
} from "@aztec/stdlib/contract"
import { deriveKeys, deriveMasterMessageSigningSecretKey } from "@aztec/stdlib/keys"
import { TxHash } from "@aztec/stdlib/tx"
import {
  fetchConfigProfile,
  isL2ContractEntry,
  resolveVersion,
  toContractServiceConfig,
} from "@obsidion/config-client"
import { Network, WITHDRAW_PROCESSOR_TIP, tokenDecimalsForNetwork } from "@obsidion/core/constants"
import {
  ContractService,
  DEFAULT_CONTRACTS,
  L1WithdrawalFinalizationReader,
  NodeContractServiceStorage,
  operatorSecret,
  PaylinkService,
  packIntent,
  SANDBOX_DKIM_OPERATOR_SECRET,
  signBridgeAdmission,
  signDkimAdmission,
  TokenService,
  createNode,
  fetchWithdrawalsWithIds,
  isWithdrawalSpent,
  loadTeeSigner,
  reconstructPaylinkPublicKeys,
  type WithdrawalPortalContext,
} from "@obsidion/sdk"
import { ObsidionWalletBackend } from "@obsidion/sdk/backend"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import { createPublicClient, erc20Abi, fallback, http, parseAbi, type Hex } from "viem"
import { foundry } from "viem/chains"

import type { SandboxDepositorConfig } from "../config.js"
import type {
  EscrowBinding,
  EscrowChain,
  EscrowDeposit,
  EscrowDepositResult,
} from "../pay/escrow.js"
import type { FundingChain } from "../pay/funding.js"
import type { InvoicePayChain } from "../pay/invoiceEscrowPay.js"
import type { InvoiceWitness } from "../pay/invoiceDeposit.js"
import type { TokenRef } from "../pay/token.js"

/** How long an operator's admission of a DKIM key is good for, from the invoice's clock. */
const ADMISSION_SECONDS = 3600

/** The two portal reads that size a burn: what L1 skims per withdrawal, and whether it still does. */
const PORTAL_CUT_ABI = parseAbi([
  "function FPC_FUNDING_CUT() view returns (uint256)",
  "function $frozen() view returns (bool)",
])

/** What the funding script parks, and what boot stores. The bridge's STORE PARAMS, verbatim. */
export interface ParkedDeposit {
  leafIndex: string
  amount: string
  recipient: string
  messageSecret: string
}

export const PARKED_DEPOSITS_FILE = "pending-deposits.json"

export interface SandboxDepositor {
  /** The depositor's L2 address: the pay router's `payer`, and what a refund returns to. */
  payer: string
  /** The sandbox oxide token. Every currency settles in it. */
  token: TokenRef
  binding: EscrowBinding
  chain: EscrowChain
  /** The invoice leg: one transaction funds an escrow at its terms and claims it to Bridge. */
  invoicePay: InvoicePayChain
  /** The bank route's funding leg, from the same account. */
  funding: FundingChain
  /** One line for `/health`. */
  describe(): string
  /** Notes the PXE can spend now. A parked deposit is claimed at the first spend, so it is not counted. */
  balance(): Promise<bigint>
  stop(): Promise<void>
}

export function parkedDepositsPath(dataDirectory: string): string {
  return join(dataDirectory, PARKED_DEPOSITS_FILE)
}

export function readParkedDeposits(dataDirectory: string): ParkedDeposit[] {
  const path = parkedDepositsPath(dataDirectory)
  if (!existsSync(path)) return []
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"))
  return Array.isArray(parsed) ? (parsed as ParkedDeposit[]) : []
}

export function writeParkedDeposits(dataDirectory: string, deposits: ParkedDeposit[]): void {
  mkdirSync(dataDirectory, { recursive: true })
  writeFileSync(parkedDepositsPath(dataDirectory), JSON.stringify(deposits, null, 2) + "\n")
}

/** The `PAYLINK_DOMAIN` the SDK read at import, checked against the origin every link is pinned to. */
function assertPaylinkDomain(walletOrigin: string): void {
  const raw = process.env.PAYLINK_DOMAIN
  if (!raw) {
    throw new Error(
      `PAYLINK_DOMAIN must be set to ${walletOrigin} — the SDK builds every payment link on it, and ` +
        "an unset value points links at production",
    )
  }
  const origin = new URL(raw).origin
  if (origin !== walletOrigin) {
    throw new Error(
      `PAYLINK_DOMAIN is ${origin} but every claim link is pinned to ${walletOrigin} ` +
        "(INVOICE_SCANNER_WALLET_ORIGIN); the two must agree",
    )
  }
}

async function headTimestamp(node: ReturnType<typeof createNode>): Promise<number> {
  const header = (await node.getBlockData("latest"))?.header
  if (!header) throw new Error("the node returned no latest block")
  return Number(header.globalVariables.timestamp)
}

/**
 * Boot the depositor against the served profile. Throws rather than degrading: a depositor that is
 * half wired funds nothing, and the pay router's 503 says so more honestly than a failed deposit.
 */
export async function createSandboxDepositor(
  config: SandboxDepositorConfig,
  walletOrigin: string,
): Promise<SandboxDepositor> {
  assertPaylinkDomain(walletOrigin)

  const profile = await fetchConfigProfile(config.profileUrl, {
    expectedProfileId: "sandbox",
    expectedNetwork: "sandbox",
  })
  const { version } = resolveVersion(profile)
  const snapshot = toContractServiceConfig(profile)
  const network = Network.SANDBOX

  const l2Address = (name: string): string => {
    const entry = version.contracts[name]
    if (!entry || !isL2ContractEntry(entry) || !entry.address) {
      throw new Error(`the sandbox profile has no deployed ${name}`)
    }
    return entry.address
  }
  const binding: EscrowBinding = {
    proofRegistry: l2Address("paylinkProofRegistry"),
    oidcKeyRegistry: l2Address(DEFAULT_CONTRACTS.oidcKeyRegistry),
  }
  const sponsorFpc = l2Address(DEFAULT_CONTRACTS.sponsorFPC)
  const operator = operatorSecret(config.dkimOperatorSecret ?? SANDBOX_DKIM_OPERATOR_SECRET)

  const node = createNode(version.nodeUrl)
  const nodeInfo = await node.getNodeInfo()
  const admissionChain = {
    chainId: BigInt(nodeInfo.l1ChainId),
    version: BigInt(nodeInfo.rollupVersion),
  }
  const wallet = await ObsidionWalletBackend.create(node, {
    proverEnabled: config.proveDeposits || Boolean(nodeInfo.realProofs),
    dataDirectory: config.dataDirectory,
  })

  ContractService.resetInstance()
  const contractService = ContractService.getInstance(
    new NodeContractServiceStorage(network),
    wallet.node,
    wallet.pxe,
    network,
    { source: "profile", config: snapshot },
  )
  await contractService.registerContractWithName(DEFAULT_CONTRACTS.sponsorFPC)
  wallet.setOwnSponsorFPCAddress(AztecAddress.fromStringUnsafe(sponsorFpc))

  // Initializerless, like the deploy admin: no deploy tx, the address derives from the key.
  const secret = Fr.fromString(config.secretKey)
  const { account } = await wallet.createAdminAccount(
    secret,
    Fr.ZERO,
    deriveMasterMessageSigningSecretKey(secret),
    undefined,
    true,
  )
  const payer = account.getAddress()

  // The enclave and the portal come from one manifest read, so a rolled portal never meets a
  // stale enclave. The viem client only reads the TEE binding on L1.
  const oxide = contractService.getOxideClient()
  if (!oxide) throw new Error("the sandbox profile names no oxide manifest")
  await oxide.initialize()
  const tuple = oxide.getCurrentTuple()
  if (!tuple) throw new Error(`no current oxide tuple at ${snapshot.oxide?.manifestUrl}`)
  const l1 = createPublicClient({
    chain: foundry,
    transport: fallback([http(version.l1RpcUrl, { timeout: 10_000 })]),
  })
  const l1Client = l1 as unknown as Parameters<typeof loadTeeSigner>[2]
  const teeSigner = await loadTeeSigner(tuple.enclaveUrl, tuple.portal as Hex, l1Client)

  const tokenService = await TokenService.create(wallet, account, undefined, teeSigner)
  const tokenAddress = tokenService.tokenAddress
  const token: TokenRef = {
    address: tokenAddress.toString(),
    symbol: (await tokenService.fetchTokenInformation()).symbol,
    decimals: tokenDecimalsForNetwork(network),
  }

  const paylinkService = new PaylinkService(
    wallet,
    account,
    tokenService,
    contractService,
    AztecAddress.fromStringUnsafe(binding.oidcKeyRegistry),
    teeSigner,
  )

  // The TEE keys each spent note and each claimed deposit off this account's own key material.
  const completeAddress = account.getCompleteAddress()
  const keys = await deriveKeys(secret)
  const resolveSpendMetadata: SpendMetadataResolver = async (nullified) => {
    if (!nullified.owner.equals(payer)) {
      throw new Error(`nullified note owner ${nullified.owner} is not the depositor ${payer}`)
    }
    return {
      creationTxHash: nullified.creationTxHash,
      ownerAddressPreimage: completeAddress,
      masterNullifierHidingKey: keys.masterNullifierHidingSecretKey,
      masterFallbackSecretKey: keys.masterFallbackSecretKey,
    }
  }
  const resolveDepositSpendMetadata = async (recipient: AztecAddress) => {
    if (!recipient.equals(payer)) {
      throw new Error(`deposit recipient ${recipient} is not the depositor ${payer}`)
    }
    return {
      ownerAddressPreimage: completeAddress,
      masterNullifierHidingKey: keys.masterNullifierHidingSecretKey,
    }
  }

  await storeParkedDeposits(config.dataDirectory, tokenService, payer)

  const chain: EscrowChain = {
    headTimestamp: () => headTimestamp(node),
    async deposit(_deposit: EscrowDeposit, _invoice?: InvoiceWitness): Promise<EscrowDepositResult> {
      // Nothing funds an escrow on its own here: an invoice escrow is funded and claimed in one
      // transaction, against both proofs, through `invoicePay`.
      throw new Error("an invoice escrow is paid through settle, not deposited")
    },
  }

  const portal = tuple.portal as Hex
  const portalContext: WithdrawalPortalContext = {
    l1Portal: portal,
    l2Portal: tuple.l2Token,
    rollupVersion: BigInt(tuple.rollupVersion),
    l1ChainId: BigInt(nodeInfo.l1ChainId),
  }
  const l1Token = tuple.token as Hex
  const pool = tuple.pool as Hex | undefined
  const releases = pool ? new L1WithdrawalFinalizationReader(l1, { portal, pool }) : null

  const funding: FundingChain = {
    source: config.standsFor,
    token,
    async withdraw({ recipient, amount }) {
      // The portal pays the recipient `amount - processorTip - proverTip - min(cut, net)`, and the
      // cut is zero once frozen. Read at send time so a rolled portal cannot leave this stale.
      const [cut, frozen] = await Promise.all([
        l1.readContract({ address: portal, abi: PORTAL_CUT_ABI, functionName: "FPC_FUNDING_CUT" }),
        l1.readContract({ address: portal, abi: PORTAL_CUT_ABI, functionName: "$frozen" }),
      ])
      const burned = amount + WITHDRAW_PROCESSOR_TIP + (frozen ? 0n : cut)

      const sent = await tokenService.exitToL1Private(
        EthAddress.fromString(recipient),
        burned.toString(),
        { useRawAmount: true, resolveSpendMetadata, resolveDepositSpendMetadata },
      )
      const mined = await sent.txPromise

      // The burn's own published log is what L1 will honour, so the exactness claim is checked
      // against it and not against what was asked for.
      const { withdrawals } = await fetchWithdrawalsWithIds(
        node,
        TxHash.fromString(mined.txHash),
        portalContext,
      )
      const published = withdrawals[0]
      if (!published || withdrawals.length !== 1) {
        throw new Error(
          `burn ${mined.txHash} published ${withdrawals.length} withdrawals, expected 1`,
        )
      }
      const lands =
        published.amount - published.processorTip - published.proverTip - (frozen ? 0n : cut)
      if (
        published.l1Recipient.toString().toLowerCase() !== recipient.toLowerCase() ||
        lands !== amount
      ) {
        throw new Error(
          `burn ${mined.txHash} lands ${lands} on ${published.l1Recipient}, wanted ${amount} on ${recipient}`,
        )
      }
      return {
        txHash: mined.txHash,
        withdrawalId: published.withdrawalId.toString() as Hex,
        burned,
      }
    },
    async released({ withdrawalId, recipient, amount }) {
      if (!(await isWithdrawalSpent(l1, portal, withdrawalId))) return { released: false }
      const l1TxHash = releases
        ? (await releases.resolveL1TxHash(withdrawalId, recipient, amount)) ?? null
        : null
      return { released: true, l1TxHash }
    },
    balanceOf: (recipient) =>
      l1.readContract({
        address: l1Token,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [recipient],
      }),
  }


  /**
   * The invoice leg: one transaction funds the escrow the terms name and claims it to the deposit
   * address Bridge signed. Both admissions are signed here, by the operator key this service holds.
   */
  const invoicePay: InvoicePayChain = {
    headTimestamp: () => headTimestamp(node),
    token,
    payer: payer.toString(),
    async withdrawalDeductions() {
      const [cut, frozen] = await Promise.all([
        l1.readContract({ address: portal, abi: PORTAL_CUT_ABI, functionName: "FPC_FUNDING_CUT" }),
        l1.readContract({ address: portal, abi: PORTAL_CUT_ABI, functionName: "$frozen" }),
      ])
      return { tip: WITHDRAW_PROCESSOR_TIP, cut: frozen ? 0n : cut }
    },
    async payInvoice({ terms, invoice, payout }) {
      // Whole hours: each expiry caps the transaction's public include-by timestamp.
      const expiry = BigInt(Math.ceil((invoice.now + ADMISSION_SECONDS) / 3600) * 3600)
      const started = Date.now()
      const sent = await paylinkService.payInvoiceEscrow(
        {
          terms: {
            payer: BigInt(terms.payer),
            token: BigInt(terms.token),
            payeeDomainHash: BigInt(terms.payeeDomainHash),
            ibanHash: BigInt(terms.ibanHash),
            invoiceMinor: terms.invoiceMinor,
            currency: terms.currency,
            ...packIntent(terms.intentId),
            funded: terms.funded,
          },
          masterSecret: Fr.random(),
          invoice: {
            now: BigInt(invoice.now),
            leafCount: invoice.leafCount,
            dkim: invoice.dkim,
            candidates: invoice.candidates,
            capsules: invoice.capsules,
            admission: await signDkimAdmission(operator, invoice.dkimKeyHash, expiry, admissionChain),
          },
          payout: {
            publicInputs: payout.publicInputs,
            proofFields: payout.proofFields,
            vk: payout.vk,
            admission: await signBridgeAdmission(
              operator,
              BigInt(payout.publicInputs[0]!),
              expiry,
              admissionChain,
            ),
          },
        },
        { resolveSpendMetadata, resolveDepositSpendMetadata },
      )
      return {
        escrowAddress: sent.escrowAddress.toString(),
        txHash: sent.txHash,
        sendMs: Date.now() - started,
      }
    },
  }

  return {
    payer: payer.toString(),
    token,
    binding,
    chain,
    funding,
    invoicePay,
    describe: () =>
      `sandbox depositor ${payer.toString()} on ${version.nodeUrl}, ${token.symbol} ${
        token.address
      }, ` + `enclave ${tuple.enclaveUrl}`,
    balance: () => tokenService.getBalance(account),
    stop: () => wallet.pxe.stop(),
  }
}

/**
 * Store every parked funding deposit into the PXE. `store_deposit` is a utility simulation, free
 * and local; the deposit itself is claimed inside the first tx that spends. A deposit the PXE
 * already holds is dropped from the file; any other failure keeps it for the next boot.
 */
export async function storeParkedDeposits(
  dataDirectory: string,
  tokenService: TokenService,
  recipient: AztecAddress,
): Promise<void> {
  const parked = readParkedDeposits(dataDirectory)
  if (parked.length === 0) return
  const contract = await tokenService.getTokenContract()
  const remaining: ParkedDeposit[] = []
  for (const deposit of parked) {
    if (deposit.recipient !== recipient.toString()) {
      throw new Error(`parked deposit is for ${deposit.recipient}, not the depositor ${recipient}`)
    }
    try {
      await contract.methods.store_deposit!(
        new Fr(BigInt(deposit.leafIndex)),
        BigInt(deposit.amount),
        recipient,
        Fr.fromHexString(deposit.messageSecret),
      ).simulate({ from: recipient })
      console.info(`[depositor] stored funding deposit ${deposit.leafIndex} (${deposit.amount})`)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      if (!/already|dedup/i.test(message)) {
        console.error(`[depositor] funding deposit ${deposit.leafIndex} not stored: ${message}`)
        remaining.push(deposit)
      }
    }
  }
  writeParkedDeposits(dataDirectory, remaining)
}
