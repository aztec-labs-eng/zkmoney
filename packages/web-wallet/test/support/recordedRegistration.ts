import type { Address, Hex } from "viem"
import type { SipaPortalTerms } from "@obsidion/sdk"
import { seedSipaDeposit } from "./sipaDeposits"

export const ORIGINAL_TABLE = "0x7777777777777777777777777777777777777777" as Address
export const ORIGINAL_PORTAL = "0x9999999999999999999999999999999999999999" as Address

export function originalTerms(token: string): SipaPortalTerms {
  return {
    portal: ORIGINAL_PORTAL,
    token: token as Address,
    depositFee: 25n * 10n ** 16n,
    txAmountCap: 10_000n * 10n ** 18n,
  }
}

export async function seedRecordedRegistration(input: {
  sipaAddress: string
  token: string
  registrationFee: bigint
  l1ChainId: number
  withoutOrigin?: boolean
  forwardingTable?: Address
  recovered?: boolean
}): Promise<void> {
  await seedSipaDeposit({
    sipaAddress: input.sipaAddress as Address,
    phase: input.recovered ? "recovered" : "broadcast",
    registrationFee: input.registrationFee.toString(),
    ...(input.recovered ? { recoveryTxHash: `0x${"ab".repeat(32)}` as Hex } : {}),
    networkId: "0xnet",
    recipientL2Address: `0x${"22".repeat(32)}`,
    messageSecret: `0x${"33".repeat(32)}`,
    recipientHash: `0x${"44".repeat(32)}`,
    recoveryAddress: "0x00000000000000000000000000000000000000aa",
    ...(input.withoutOrigin
      ? {}
      : {
          origin: {
            sipaFactory: "0x00000000000000000000000000000000000000e7" as Address,
            implementation: "0x00000000000000000000000000000000000000e8" as Address,
            intentHash: `0x${"55".repeat(32)}` as Hex,
            rollupVersion: "1",
            resweepable: false,
            protocol: "account" as const,
            recoveryAccount: "0x00000000000000000000000000000000000000aa" as Address,
            recoveryCommitment: `0x${"66".repeat(32)}` as Hex,
            accountFactory: "0x00000000000000000000000000000000000000e9" as Address,
            forwardingTable: input.forwardingTable ?? ORIGINAL_TABLE,
          },
        }),
    l1ChainId: input.l1ChainId,
    amountAtomic: "0",
    tokenSymbol: "DAI",
    startTime: Date.now(),
    tokenAddress: input.token as Address,
    intent: "registration",
  })
}
