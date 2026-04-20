import { log } from "../log.ts"
import type { ResolvedConfig } from "../config.ts"
import { buildAztecFundTransfer } from "@obsidion/sdk"
import { loadOrCreateIdentity } from "../identity.ts"
import { createXmtpClient, sendPaymentMetadata } from "../xmtp.ts"
import { resolveByTag } from "../registry.ts"
import { resolveTag as resolveEnsTag } from "../ens.ts"
import { ensureFunded, getOrCreateWallet } from "../aztec.ts"

const DEFAULT_TOKEN_ADDRESS =
  "0x0c8c7e67a3eccac31a00153678c30c5179f250c7302c2b9ee4c72dbd3b38f118"
const DEFAULT_TOKEN = { address: DEFAULT_TOKEN_ADDRESS, symbol: "USDC", decimals: 6 }

export interface SendPaymentOptions {
  tag: string
  recipient: string
  amountAtomic: string
  tokenAddress?: string
  config: ResolvedConfig
}

export async function runSendPayment(opts: SendPaymentOptions): Promise<void> {
  if (!/^[1-9][0-9]*$/.test(opts.amountAtomic)) {
    throw new Error(`amountAtomic must be a positive integer, got "${opts.amountAtomic}"`)
  }

  // Resolve recipient on both registries up front so we fail fast if either
  // mapping is missing — no on-chain operation is wasted in that case.
  const xmtpResolved = await resolveByTag({
    tag: opts.recipient,
    registryUrl: opts.config.xmtpRegistryUrl,
  })
  if (!xmtpResolved || !xmtpResolved.xmtpInboxId) {
    throw new Error(`Recipient tag "${opts.recipient}" not found in xmtp-registry`)
  }
  const ensResolved = await resolveEnsTag({
    tag: opts.recipient,
    gatewayUrl: opts.config.ensGatewayUrl,
  })
  if (!ensResolved) {
    throw new Error(`Recipient tag "${opts.recipient}" not found in ens-gateway`)
  }

  const identity = await loadOrCreateIdentity({
    tag: opts.tag,
    network: opts.config.network,
    fresh: false,
    home: opts.config.home,
  })

  const amount = BigInt(opts.amountAtomic)

  // 1. Aztec wallet bootstrap. Same path as the bridge-relayer: in-process PXE,
  //    sponsor FPC resolved from the address registry, deterministic admin
  //    Schnorr account derived from the CLI's secret.
  const wallet = await getOrCreateWallet({
    identity,
    nodeUrl: opts.config.aztecNodeUrl,
    network: opts.config.network,
    addressRegistryUrl: opts.config.addressRegistryUrl,
  })

  // 2. Pick the token to transfer. Default to USDC from the address registry;
  //    only fall back to the hardcoded fixture if the registry has no entry.
  const tokenAddress =
    opts.tokenAddress ?? wallet.defaultTokenAddress ?? DEFAULT_TOKEN_ADDRESS
  const token = { address: tokenAddress, symbol: "USDC", decimals: 6 }

  // 3. Top up via the bridge faucet (same flow as the mobile wallet's useFaucet).
  await ensureFunded({ wallet, amountAtomic: amount })

  // 4. Real on-chain transfer. Strict ordering: XMTP send only fires after
  //    the local tx is confirmed, so the metadata always references real state.
  log.info("performing tag-to-tag transfer", {
    from: identity.persisted.tag,
    to: opts.recipient,
    toL2Address: ensResolved.l2Address,
    amountAtomic: amount.toString(),
    token: token.address,
  })
  const { txHash } = await wallet.transferToTag({
    recipientL2Address: ensResolved.l2Address,
    tokenAddress: token.address,
    amountAtomic: amount,
  })
  log.info("transfer confirmed", { txHash })

  // 3. Build verifiable metadata referencing the real tx hash.
  const content = buildAztecFundTransfer({
    senderTag: identity.persisted.tag,
    noteHash: txHash,
    token,
    amountAtomic: opts.amountAtomic,
    networkId: `aztec-${opts.config.network}`,
  })

  // 4. Send via XMTP custom content type.
  const client = await createXmtpClient({ identity, env: opts.config.xmtpEnv })
  const messageId = await sendPaymentMetadata(client, xmtpResolved.xmtpInboxId, content)
  log.info("payment metadata sent", { messageId, txHash })
}
