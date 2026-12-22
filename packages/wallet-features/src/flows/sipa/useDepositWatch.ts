import { useState } from "react"
import type { Address } from "viem"
import {
  memoryStore,
  type ReadonlyStore,
  type Session,
  type SipaDeposit,
  type Task,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"

export interface DepositWatch {
  balance: bigint
  token?: Address
  record?: SipaDeposit
  readAt?: number
  read: () => Promise<void>
}

export function useSipaRecord(
  { sipaDeposits }: Pick<Session, "sipaDeposits">,
  address: string | null,
): SipaDeposit | undefined {
  const key = address?.toLowerCase()
  return useStore(sipaDeposits.view, ({ records }) =>
    key ? records.find((r) => r.sipaAddress.toLowerCase() === key) : undefined,
  )
}

export function useDepositWatch(
  session: Pick<Session, "sipaDeposits" | "wake"> & {
    sipaPipeline: { observedAt: ReadonlyStore<number | undefined> } | null
    tasks: { sipaCheck: Task | null }
  },
  address: Address | null,
): DepositWatch {
  const record = useSipaRecord(session, address)
  const { sipaPipeline, tasks, wake } = session
  const [neverRead] = useState(() => memoryStore<number | undefined>(undefined).readonly)
  const passAt = useStore(address && sipaPipeline ? sipaPipeline.observedAt : neverRead)
  const read = tasks.sipaCheck
  const balance = BigInt(record?.heldBalance ?? 0)
  return {
    balance,
    token: balance > 0n ? (record?.tokenAddress as Address | undefined) : undefined,
    record,
    readAt: record?.observedFrom ? passAt : undefined,
    read: () => (read ? wake(read) : Promise.resolve()),
  }
}
