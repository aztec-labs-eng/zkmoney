// Accounts over the booted wallet: what sign-in reads the chain through, the account in the PXE,
// its token and what it pays.
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { Pace } from "@obsidion/core/cadence"
import type { Network } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import { loadOxideDeployment, type PinnedOxideDeployment } from "@obsidion/core/oxide"
import type { OxideEnvProfile, OxideEnvTuple } from "@obsidion/core/types"
import {
  createOxideL1Reader,
  createOxideTeeSignerSource,
  accountContacts,
  resolveTagViaRegistry,
  within,
  type QueryFactory,
  type ReadonlyStore,
} from "@obsidion/front-core/headless"
import {
  TokenService,
  WebAuthnAlphaAuthProvider,
  readClaimFpcIdentityCatalog,
  type ObsidionWallet,
} from "@obsidion/sdk"
import { defineChain, type Address, type PublicClient } from "viem"
import type { NativeSign } from "../platform/host"
import type { PasskeyAssertion } from "../protocol"
import { feedSources } from "@obsidion/wallet-features/flows/feedSources"
import { openActivity } from "./activity"
import { openContacts } from "./contacts"
import type { FoundAccount, OpenedAccount } from "./engine"
import type { PaymentStage } from "./paymentStage"
import { bridgedSession } from "./bridged"
import { openPayments, paylinkUrl } from "./payments"
import { openAccountSession, type MobilePage } from "./session"
import { signIn, type SignInChain, type SignedIn } from "./signIn"
import { passkeySigner } from "./signer"

/** The booted wallet and what named its chain. */
export interface WalletContext {
  wallet: ObsidionWallet
  /** For the reads a sign-in waits on: it gives up within seconds. */
  l1: PublicClient
  l1RpcUrl: string
  nodeUrl: string
  network: Network
  l1ChainId: number
  /** The rollup version the boot checks settled on. */
  rollupVersion: string
  oxide: OxideEnvProfile
  /** The web wallet a link the account makes opens in. */
  linkOrigin: string
  /** What each account's Session reads of the page. */
  page: MobilePage
}

/** The page's own primitives, which every reader and store here is built over. */
export interface PageDeps {
  query: QueryFactory
  now: () => number
  pace: Pace
  /** Whether the app is in front: the page's polls pause while it is not. */
  visible: ReadonlyStore<boolean>
  /** The domain the account's passkeys belong to. */
  rpId: string
  sign?: NativeSign
  /** Hears the account's signer, which moves the payment's stage. */
  payment: Pick<PaymentStage, "hear">
}

/** Past the minute one connect is given: the service waits without end for a deployment that names no enclave. */
const TEE_READY_MS = 90_000

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

const required = <K extends keyof OxideEnvTuple>(tuple: OxideEnvTuple, field: K) => {
  const value = tuple[field]
  if (!value) throw new WalletError("config.invalid", `the Oxide deployment names no ${field}`)
  return value
}

/** Signs accounts in on `ctx`'s wallet. */
export function openAccounts(ctx: WalletContext, page: PageDeps) {
  const { wallet, l1, network, l1ChainId } = ctx
  const contracts = wallet.contractService

  const deployment = page.query<[], PinnedOxideDeployment>("deployment", {
    load: () => loadOxideDeployment({ ...ctx.oxide, network }),
  })

  /** The profile's bridge, as the manifest loader completes it: mainnet's entry names no domain. */
  const pinnedTuple = async () => (await deployment().read()).pinned.tuple

  /** What names an account on Ethereum, for this rollup alone. */
  const signInChain = async (tuple: OxideEnvTuple): Promise<SignInChain> => {
    const { rollupVersion } = ctx
    const bindings = await readClaimFpcIdentityCatalog(wallet, contracts)
    return {
      deriveAddress: async (msk, passkeys) =>
        (await wallet.deriveAccountAddress(msk, passkeys)).toString(),
      identity: {
        reader: createOxideL1Reader(l1),
        registry: required(tuple, "registry") as Address,
        rollupVersion,
        catalog: bindings.map((binding) => ({
          fpcAddress: binding.fpcAddress,
          accountFactory: binding.accountFactory as Address,
          namePortal: binding.namePortal as Address,
          rollupVersion,
        })),
      },
      ensDomain: required(tuple, "ensDomain"),
    }
  }

  /**
   * The account in the PXE, with its token. A fresh PXE holds no token immutables, and reads a
   * balance of zero without them.
   */
  const open = async (
    tuple: OxideEnvTuple,
    found: SignedIn,
    tag: string,
  ): Promise<OpenedAccount> => {
    const key = Buffer.from(found.pubkeyHex, "hex")
    const provider = new WebAuthnAlphaAuthProvider(
      key.subarray(0, 32),
      key.subarray(32),
      passkeySigner(page.sign, key, page.payment.hear),
      found.passkeys,
    )
    const account = await wallet.createObsidionAccount(found.msk, provider)
    const recipient = account.getAddress()

    const mainToken = required(tuple, "l2Token")
    await wallet.ensureTokenImmutablesStored(contracts, AztecAddress.fromStringUnsafe(mainToken))
    const main = await TokenService.create(wallet, account)
    const { symbol, decimals } = await main.fetchTokenInformation()
    const teeSignerSource = createOxideTeeSignerSource({
      l1RpcUrl: ctx.l1RpcUrl,
      l1Chain: defineChain({
        id: l1ChainId,
        name: "L1",
        nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
        rpcUrls: { default: { http: [ctx.l1RpcUrl] } },
      }),
      getTuple: () => tuple,
      oxideClient: () => contracts.getOxideClient(),
    })
    const registry = {
      publicClient: l1,
      manifestUrl: ctx.oxide.manifestUrl,
      portal: ctx.oxide.portal,
      network,
      ...(ctx.oxide.expectedGitSha && { expectedGitSha: ctx.oxide.expectedGitSha }),
    }
    const resolveTag = (tag: string) => resolveTagViaRegistry(tag, { ...registry, tuple })
    const session = await openAccountSession(ctx.page, {
      account,
      token: main,
      keys: { secretKey: found.msk, authProvider: provider },
      teeSignerSource,
      tag,
      sync: {
        display: { symbol, decimals },
        resolveTag,
        linkFor: (params) => paylinkUrl(ctx.linkOrigin, params),
      },
    })
    const { teeSigner } = session
    // A sign-in and a balance need none of these, so each exists once a payment asks for it.
    const connected = async () => {
      session.assetsWanted.set(true)
      // A payment connects now, where the service would wait out its backoff after a failure.
      if (teeSigner.get().status === "failed") teeSigner.retry()
      return within(teeSigner.ready(), "TEE signer", { ms: TEE_READY_MS })
    }
    const book = accountContacts(session)
    const payments = openPayments({
      account,
      token: main,
      resolveTag,
      tag,
      networkId: wallet.networkId,
      linkOrigin: ctx.linkOrigin,
      requests: session.requests,
      now: page.now,
    })

    const activity = openActivity({
      // Every row, where the Session's own feed lists Home's newest.
      feed: feedSources(session.feedBase, session.accountSync.transactions),
      wallet,
      account,
      tag,
      network,
      nodeUrl: ctx.nodeUrl,
      contacts: book,
    })
    const contacts = openContacts({
      book,
      transactions: session.accountSync.transactions,
      // A save commits to what a fresh manifest names, as the web wallet's does.
      resolveFresh: (tag) => resolveTagViaRegistry(tag, registry),
    })

    return {
      ...payments,
      running: session.operations.running,
      activity,
      contacts,
      bridged: bridgedSession(session, {
        prepare: connected,
        tag,
        networkId: wallet.networkId,
      }),
      address: recipient.toString(),
      tag,
      balance: session.accountSync.balance,
      refresh: session.accountSync.refresh,
      close: session.close,
    }
  }

  return {
    async find(assertion: PasskeyAssertion): Promise<FoundAccount> {
      const tuple = await pinnedTuple()
      const found = await signIn(await signInChain(tuple), assertion)
      const held = await wallet.pxe.getRegisteredAccounts()
      return {
        stale: held.some((other) => !same(other.address.toString(), found.address)),
        ...(found.tag && { tag: found.tag }),
        name: found.name,
        open: (tag) => open(tuple, found, tag),
      }
    },
  }
}
