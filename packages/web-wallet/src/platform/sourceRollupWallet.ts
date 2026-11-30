import { createLogger } from "@aztec-labs/foundation/log"
import {
  createNode,
  ObsidionWallet,
  type AlphaAuthProvider,
  type ObsidionAccount,
} from "@obsidion/sdk"
import type { WebWalletConfig } from "../config/env"
import { barretenbergWasm } from "./barretenberg"
import type { SourceChainKeys } from "@obsidion/front-core"
import { rootSigner } from "@obsidion/wallet-features/flows/identity/rootSigner"
import { SESSION_ERRORS } from "./auth/sessionErrors"
import { createPxeStore } from "@obsidion/front-core/opfs"
import { beforePageExit } from "./storage/walletStorage"

export interface SourceRollupWallet {
  wallet: ObsidionWallet
  account: ObsidionAccount
}

/** An opened account, with the session signer it was made for. */
interface Signed {
  source: SourceRollupWallet
  signer: AlphaAuthProvider
}

// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
const opened = new Map<string, Promise<Signed>>()

/**
 * The account on a rollup a cutover left: that rollup's node, and a PXE over the store this browser kept for it, so
 * the notes the account held there stay readable. One per node for the page's lifetime, beside the active PXE. The
 * account is the identity's one-key account, where its funds there are whatever set it signs for now; a new session
 * signer re-signs it. A custom old-network node gets its own store, as the active node's `nodeEndpointDigest` gives
 * it one.
 */
export async function openSourceRollupWallet(
  config: WebWalletConfig,
  nodeUrl: string,
  active: SourceRollupWallet,
  auth: SourceChainKeys,
): Promise<SourceRollupWallet> {
  const { account } = active
  let signed = opened.get(nodeUrl)
  if (!signed) {
    const opening = open(config, nodeUrl, active, auth)
    const offExit = beforePageExit(() => stopOnceOpen(opening))
    opened.set(nodeUrl, opening)
    opening.catch(() => {
      opened.delete(nodeUrl)
      offExit()
    })
    signed = opening
  }
  const held = await signed
  if (held.signer === account.getAuthProvider()) return held.source
  // The session signs with another key now: the source account takes it, or stays as it was.
  const first = signed
  const resigned = signedAs(held.source.wallet, account, auth)
  opened.set(nodeUrl, resigned)
  resigned.catch(() => opened.set(nodeUrl, first))
  return (await resigned).source
}

/** Stops the PXE before a page exit, after an open in flight: it writes its own OPFS store. */
async function stopOnceOpen(opening: Promise<Signed>): Promise<void> {
  const [held] = await Promise.allSettled([opening])
  if (held.status === "fulfilled") await held.value.source.wallet.pxe.stop()
}

async function signedAs(
  wallet: ObsidionWallet,
  account: ObsidionAccount,
  auth: SourceChainKeys,
): Promise<Signed> {
  const { secretKey, provider } = await rootSigner(account, auth, SESSION_ERRORS)
  const source = { wallet, account: await wallet.createObsidionAccount(secretKey, provider) }
  return { source, signer: account.getAuthProvider() }
}

async function open(
  { proverEnabled, sourceRollupApiKey, sourceNodeEndpointDigest }: WebWalletConfig,
  nodeUrl: string,
  { account, wallet: active }: SourceRollupWallet,
  auth: SourceChainKeys,
): Promise<Signed> {
  await rootSigner(account, auth, SESSION_ERRORS)
  const node = createNode(nodeUrl, sourceRollupApiKey)
  const { rollupAddress } = await node.getL1ContractAddresses()
  const store = await createPxeStore(rollupAddress.toString(), sourceNodeEndpointDigest)
  try {
    const wallet = await ObsidionWallet.create(
      node,
      { proverEnabled },
      { loggers: { pxe: createLogger("pxe:source") }, proverOrOptions: barretenbergWasm(), store },
      { contractService: () => active.contractService, tokenImmutables: active.tokenImmutables },
    )
    return await signedAs(wallet, account, auth)
  } catch (error) {
    await store.close()
    throw error
  }
}
