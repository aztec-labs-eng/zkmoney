import type { PaylinkAsset } from "../../../domain"

export const PAYLINKS: PaylinkAsset[] = [
  {
    kind: "paylink",
    id: "pl-unclaimed",
    envId: "v5-portal2",
    tokenSymbol: "BOLD",
    amount: "25",
    lifecycle: "found",
    discoveredAt: "2026-07-21",
    role: "recipient",
    status: "unclaimed",
  },
  {
    kind: "paylink",
    id: "pl-claimed",
    envId: "v6",
    tokenSymbol: "GILD",
    amount: "10",
    lifecycle: "confirmed",
    discoveredAt: "2026-07-10",
    role: "recipient",
    status: "claimed",
    claimedAt: "2026-07-14",
  },
  {
    kind: "paylink",
    id: "pl-expired",
    envId: "v5-portal1",
    tokenSymbol: "BOLD",
    amount: "60",
    lifecycle: "found",
    discoveredAt: "2026-02-27",
    role: "creator",
    status: "expired",
  },
]
