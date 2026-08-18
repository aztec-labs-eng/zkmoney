/**
 * Boot-time migration detection: fetch the oxide manifest's retired deployments
 * (`versions.<v>.history[]`) and pop the "Migration detected" modal when the signed-in account
 * still holds residual funds on any of them (`probeHistoricResiduals`). Mounted inside WalletGate
 * (post-PXE, post-unlock) because the probes need the wallet + account.
 *
 * Close is a SESSION dismiss only — funds on a retired deployment stay detectable, so the modal
 * returns next boot until they are migrated. Detection failures are swallowed: this must never
 * break the wallet's boot.
 */
import { useEffect, useState } from "react"
import {
  deriveRefundableSipaSources,
  deriveStealthKey,
  setupSipaDiscovery,
  useAccountContext,
  useAztecContext,
  TransactionStorage,
} from "@obsidion/front-core"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { erc20Abi, type Address } from "viem"
import {
  fetchSipaNotes,
  getSipaBroadcasterArtifact,
  IntraRollupMigrationService,
  isSipaDepositClaimed,
  SIPABroadcasterContract,
} from "@obsidion/sdk"
import { getConfig } from "../../config/env"
import { l1PublicClient } from "../../config/oxideTuple"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { shortAddr } from "../../ui/format"
import { probeHistoricResiduals, type HistoricResidualSummary } from "./historicResiduals"

// NOTE: This is intra migration.

export function MigrationDetectionMount() {
  const { obsidionWallet } = useAztecContext()
  const { obsidionAccount } = useAccountContext()
  const [residuals, setResiduals] = useState<HistoricResidualSummary[]>([])
  const [currentPortal, setCurrentPortal] = useState("")
  const [dismissed, setDismissed] = useState(false)

  useEffect(() => {
    if (!obsidionWallet || !obsidionAccount) return
    let cancelled = false
    void (async () => {
      const config = getConfig()
      const { current, historic } = await IntraRollupMigrationService.detectHistoricDeployments(
        config.oxideProfile,
      )
      // Steady state: no retired deployments in the manifest — zero probe cost.
      if (historic.length === 0) return

      const publicClient = l1PublicClient(config)
      const msk = await getAuthService().getSecretKey()
      if (!msk) return
      const stealthPublicKey = deriveStealthKey(msk).publicKey
      const recipient = obsidionAccount.getAddress()
      const depositMetadata = await (
        await obsidionAccount.makeDepositSpendMetadataResolver()
      )(recipient as never)
      const scanHead = await publicClient.getBlockNumber({ cacheTime: 0 })
      const broadcasterArtifact = await getSipaBroadcasterArtifact()
      const found = await probeHistoricResiduals({
        wallet: obsidionWallet,
        account: obsidionAccount,
        publicClient,
        current,
        historic,
        rows: await TransactionStorage.get(webStorage).getTransactions(),
        sipaDiscovery: {
          scanRange: { fromBlock: 0n, toBlock: scanHead },
          sources: async (tuple) => {
            const { broadcaster } = await setupSipaDiscovery({
              pxe: obsidionWallet.pxe as never,
              node: obsidionWallet.node as never,
              publicClient,
              tuple,
              network: config.network,
            })
            const contract = SIPABroadcasterContract.at(
              broadcaster,
              broadcasterArtifact,
              obsidionWallet as never,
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
            isSipaDepositClaimed(obsidionWallet.node as never, {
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
      if (cancelled) return
      setCurrentPortal(current.portal)
      setResiduals(found.filter((r) => r.hasResiduals))
    })().catch(() => {})
    return () => {
      cancelled = true
    }
  }, [obsidionWallet, obsidionAccount])

  if (dismissed || residuals.length === 0) return null

  return (
    <div className="ww-modal-overlay" onClick={() => setDismissed(true)}>
      <div
        className="ww-modal"
        data-testid="migration-detected-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <h2>Migration detected</h2>
        <p>
          Your funds live on a retired deployment. Migrate them to keep everything in one place.
        </p>
        {residuals.map((r) => (
          <p key={r.tuple.portal} className="ww-text-muted">
            {shortAddr(r.tuple.portal)} → {shortAddr(currentPortal)}
            {r.balance > 0n ? " · balance" : ""}
            {r.sweptDeposits > 0 ? ` · ${r.sweptDeposits} unclaimed deposit(s)` : ""}
            {r.inTransitDeposits > 0 ? ` · ${r.inTransitDeposits} deposit(s) in transit` : ""}
            {r.paylinkEscrows > 0 ? ` · ${r.paylinkEscrows} open paylink(s)` : ""}
          </p>
        ))}
        <button type="button" onClick={() => setDismissed(true)}>
          Close
        </button>
      </div>
    </div>
  )
}
