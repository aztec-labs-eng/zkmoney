import type { Address } from "viem"
import { DEMO_HANDLE } from "./demoFixtures"
import type { DepositAddress } from "@obsidion/wallet-features/sipa/depositTarget"

const DEMO_DEPOSIT_SIPA = "0x51a0de905170000000000000000000000000d0e5" as Address

export function demoDepositAddress(tag = DEMO_HANDLE): DepositAddress {
  return { address: DEMO_DEPOSIT_SIPA, name: `${tag}.zk.money` }
}
