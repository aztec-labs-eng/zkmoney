/**
 * Process manually: when no relayer ran the account's record update on Ethereum, the user's L1
 * wallet sends it. Its sponsored broadcast was the account's one free transaction on this version,
 * so the update can't be broadcast again. It pays no fees, so the wallet pays only gas.
 */
import { useEffect, useState } from "react"
import type { Address, Hex } from "viem"
import { SWAP_STUCK_THRESHOLD_MS, type MetadataMigrationRecord } from "@obsidion/front-core"
import { getConfig } from "../../config/env"
import { l1PublicClient } from "../../config/oxideTuple"
import { isDesktopL1SubmitActive } from "../../platform/desktopBridge"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import {
  desktopBridgeChannel,
  injectedWalletChannel,
  type L1ExitChannel,
} from "../deposit/sipaRecovery"
import type { ManualExitRunOptions } from "../withdraw/ManualExitSheet"
import type { createWebMetadataMigration } from "./createWebMetadataMigration"

const ALREADY_RAN = "A relayer sent your account update first."
const FAILED = "Your account update failed on Ethereum, so your account was not updated."

const POLL_MS = 15_000

/**
 * Whether the user may send `record`'s record update: its broadcast landed, and no relayer ran it
 * within the wait a swap gets before Run swap manually. A run with no send time, saved before it was
 * kept or waiting on an earlier run's broadcast, is offered at once.
 */
export function recordUpdateStalled(
  record: MetadataMigrationRecord | null | undefined,
  now = Date.now(),
): boolean {
  return (
    record?.phase === "awaitingMessages" &&
    record.metadataSettled === false &&
    now - (record.bootstrapSentAt ?? 0) >= SWAP_STUCK_THRESHOLD_MS
  )
}

/** The saved run at `key` while its record update is stalled; read again every few seconds. */
export function useStalledRecordUpdate(
  key: string | undefined,
): MetadataMigrationRecord | undefined {
  const [stalled, setStalled] = useState<MetadataMigrationRecord>()
  useEffect(() => {
    setStalled(undefined)
    if (!key) return
    let live = true
    const read = async () => {
      const raw = await webStorage.getItem(key).catch(() => null)
      if (!live) return
      const record = raw ? (JSON.parse(raw) as MetadataMigrationRecord) : undefined
      setStalled(recordUpdateStalled(record) ? record : undefined)
    }
    void read()
    const timer = setInterval(() => void read(), POLL_MS)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [key])
  return stalled
}

type RecordUpdateStatus = "pending" | "succeeded" | "failed"

export interface RecordUpdateSendDeps {
  channel: Pick<L1ExitChannel, "sendTransaction" | "waitForReceipt">
  /** What the chain shows about the update. */
  status: () => Promise<RecordUpdateStatus>
  /** The update as one L1 call, checked against the chain. */
  call: () => Promise<{ to: Address; data: Hex }>
}

/** Throws once the update ran, or can never run. */
function stillToRun(status: RecordUpdateStatus) {
  if (status === "succeeded") throw new Error(ALREADY_RAN)
  if (status === "failed") throw new Error(FAILED)
}

/** Send the record update from the channel's wallet. Resolves to the L1 tx hash. */
export async function sendRecordUpdate(deps: RecordUpdateSendDeps): Promise<Hex> {
  stillToRun(await deps.status())
  let hash: Hex
  try {
    const { to, data } = await deps.call()
    hash = await deps.channel.sendTransaction(to, data)
  } catch (e) {
    // A relayer that ran it after the read fails the check or the gas estimate.
    stillToRun(await deps.status().catch(() => "pending" as const))
    throw e
  }
  if (!(await deps.channel.waitForReceipt(hash))) {
    stillToRun(await deps.status())
    throw new Error(
      `Transaction ${hash} reverted, so your account was not updated. Try again in a little while.`,
    )
  }
  // A failed account call still succeeds, and so does a replacement the wallet sent instead.
  const after = await deps.status()
  if (after === "failed") throw new Error(FAILED)
  if (after === "pending")
    throw new Error(
      `Transaction ${hash} didn't run your account update. Try again in a little while.`,
    )
  return hash
}

/** Send `record`'s record update over whichever channel this build has. Resolves to the L1 tx hash. */
export async function selfSendRecordUpdate(
  registration: () => ReturnType<typeof createWebMetadataMigration>,
  record: MetadataMigrationRecord,
  opts: ManualExitRunOptions,
): Promise<Hex> {
  const plan = record.plan
  if (!plan) throw new Error("This upgrade has no account update to send")
  const config = getConfig()
  const session = await registration()
  const channel = isDesktopL1SubmitActive()
    ? desktopBridgeChannel({
        // The update's EntryPoint call pays the account its fees, which are zero.
        destination: session.owner,
        chainId: config.l1ChainId,
        publicClient: l1PublicClient(config),
        display: { title: "Update your zk.money account", lines: [] },
        onHelperOpened: opts.onHelperOpened,
        onStage: opts.onStage,
      })
    : await injectedWalletChannel(config, { from: opts.from, onStage: opts.onStage })
  return sendRecordUpdate({
    channel,
    status: () => session.service.recordUpdateStatus(plan),
    call: () => session.service.recordUpdateCall(plan),
  })
}
