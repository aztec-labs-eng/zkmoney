/**
 * Session wiring for historic residual detection: fetch `versions.<v>.history[]`, bind the
 * unlocked wallet's stealth key / PXE / L1 client, and run `probeHistoricResiduals`. Returns
 * null when there is no history or the wallet is locked.
 */
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  deriveRefundableSipaSources,
  deriveStealthKey,
  setupSipaDiscovery,
  TransactionStorage,
  WithdrawalStorage,
} from "@obsidion/front-core"
import {
  fetchSipaNotes,
  getSipaBroadcasterArtifact,
  IntraRollupMigrationService,
  isSipaDepositClaimed,
  SIPABroadcasterContract,
  type ObsidionAccount,
  type ObsidionWallet,
} from "@obsidion/sdk"
import { erc20Abi, type Address } from "viem"
import { getConfig } from "../../config/env"
import { l1PublicClient } from "../../config/oxideTuple"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import {
  countPendingWithdrawals,
  probeHistoricResiduals,
  type HistoricResidualSummary,
} from "./historicResiduals"

export async function probeAccountResiduals(
  wallet: ObsidionWallet,
  account: ObsidionAccount,
): Promise<{
  current: OxideEnvTuple
  residuals: HistoricResidualSummary[]
  /** Non-terminal withdrawals, surfaced so the user knows they are untouched. */
  pendingWithdrawals: number
} | null> {
  const config = getConfig()
  const { current, historic } = await IntraRollupMigrationService.detectHistoricDeployments(
    config.oxideProfile,
  )
  if (historic.length === 0) {
    console.info("[migration] no historic deployments in manifest")
    return null
  }

  const publicClient = l1PublicClient(config)
  const msk = await getAuthService().getSecretKey()
  if (!msk) {
    console.info("[migration] wallet locked — probe skipped")
    return null
  }
  const stealthPublicKey = deriveStealthKey(msk).publicKey
  const recipient = account.getAddress()
  const depositMetadata = await (
    await account.makeDepositSpendMetadataResolver()
  )(recipient as never)
  const scanHead = await publicClient.getBlockNumber({ cacheTime: 0 })
  const broadcasterArtifact = await getSipaBroadcasterArtifact()
  const found = await probeHistoricResiduals({
    wallet,
    account,
    publicClient,
    current,
    historic,
    rows: await TransactionStorage.get(webStorage).getTransactions(),
    sipaDiscovery: {
      scanRange: { fromBlock: 0n, toBlock: scanHead },
      sources: async (tuple) => {
        const { broadcaster } = await setupSipaDiscovery({
          pxe: wallet.pxe as never,
          node: wallet.node as never,
          publicClient,
          tuple,
          network: config.network,
          resolverFallbackTuple: current,
        })
        const contract = SIPABroadcasterContract.at(
          broadcaster,
          broadcasterArtifact,
          wallet as never,
        )
        const notes = await fetchSipaNotes(contract, recipient as never)
        return deriveRefundableSipaSources({
          notes: notes.map((note) => ({
            messageSecret: note.sharedSecretSalt.toString(),
            resweepable: note.resweepable,
          })),
          recipientL2Address: recipient.toString(),
          stealthPublicKey,
          tuple,
          readSipaImplementation: (registry) =>
            publicClient.readContract({
              address: registry as Address,
              abi: [
                {
                  type: "function",
                  name: "sipaImplementation",
                  stateMutability: "view",
                  inputs: [],
                  outputs: [{ type: "address" }],
                },
              ] as const,
              functionName: "sipaImplementation",
            }),
        })
      },
      balance: (tuple, sipaAddress) =>
        publicClient.readContract({
          address: tuple.token as Address,
          abi: erc20Abi,
          functionName: "balanceOf",
          args: [sipaAddress as Address],
        }),
      claimed: (tuple, deposit) =>
        isSipaDepositClaimed(wallet.node as never, {
          l1Portal: tuple.portal as Address,
          l1ChainId: BigInt(config.l1ChainId),
          l2Token: AztecAddress.fromStringUnsafe(tuple.l2Token),
          rollupVersion: BigInt(tuple.rollupVersion),
          recipient,
          messageSecret: Fr.fromString(deposit.messageSecret),
          amount: deposit.amount,
          inboxIndex: deposit.messageLeafIndex,
          masterNullifierHidingKey: depositMetadata.masterNullifierHidingKey as never,
        }),
    },
  })
  const withdrawals = WithdrawalStorage.get(webStorage)
  await withdrawals.load()
  return {
    current,
    residuals: found.filter((r) => r.hasResiduals),
    pendingWithdrawals: countPendingWithdrawals(withdrawals.list()),
  }
}
