import { describe, expect, it, vi } from "vitest"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { EthAddress } from "@aztec/foundation/eth-address"
import { Fr } from "@aztec/aztec.js/fields"
import type { IntraRollupMigrationDeps } from "../../src/services/IntraRollupMigrationService.js"
import type { WithdrawalBroadcastOptions } from "../../src/services/withdrawalBroadcasts.js"

vi.mock("@oxide/l1-contracts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@oxide/l1-contracts")>()),
  OxidePortalContract: class {
    async getUnderlying() {
      return EthAddress.fromString(`0x${"11".repeat(20)}`)
    }
  },
}))
vi.mock("../../src/services/sipaClaim.js", () => ({ readDepositFee: async () => 1n }))
vi.mock("../../src/services/sipaIntents.js", () => ({
  readDepositSIPAImplementation: async () => `0x${"22".repeat(20)}`,
}))

import { IntraRollupMigrationService } from "../../src/services/IntraRollupMigrationService.js"
import { withdrawalBroadcasts } from "../../src/services/withdrawalBroadcasts.js"

const oldToken = AztecAddress.fromBigIntUnsafe(10n)
const source = {
  portal: `0x${"33".repeat(20)}`,
  token: `0x${"11".repeat(20)}`,
  l2Token: oldToken.toString(),
}
const live = {
  ...source,
  portal: `0x${"44".repeat(20)}`,
  l2Token: AztecAddress.fromBigIntUnsafe(11n).toString(),
}
const recipient = EthAddress.fromString(`0x${"55".repeat(20)}`)
const contractService = {
  getOxideClient: () => ({ initialize: async () => {}, getCurrentTuple: () => live }),
}

describe("migration withdrawal source", () => {
  it.each([false, true])(
    "keeps the historic deployment through the burn setup (sponsored=%s)",
    async (sponsored) => {
      const accepted = new Error("withdrawal source accepted")
      const exit = vi.fn(async (options: { withdrawal?: WithdrawalBroadcastOptions }) => {
        await withdrawalBroadcasts(
          {} as never,
          contractService as never,
          oldToken,
          recipient,
          options.withdrawal,
        )
        throw accepted
      })
      const broadcastSipa = vi.fn(async () => {})
      const deps = {
        node: {
          getNodeInfo: async () => ({ rollupVersion: 1 }),
          getBlock: async () => ({ header: { globalVariables: { timestamp: 86400n } } }),
        },
        fromTokenService: {
          tokenAddress: oldToken,
          exitToL1Private: (
            _recipient: unknown,
            _amount: unknown,
            options: Parameters<typeof exit>[0],
          ) => exit(options),
          exitToL1PrivateSponsored: (
            _recipient: unknown,
            _amount: unknown,
            _sponsor: unknown,
            options: Parameters<typeof exit>[0],
          ) => exit(options),
        },
        from: source,
        to: { portal: live.portal, sipaFactory: recipient.toString(), pool: recipient.toString() },
        selfResolver: {
          resolveAddress: async () => ({
            sipaAddress: recipient.toString(),
            sipaArgs: {},
            resolution: { nonce: 0, messageSecret: Fr.ONE },
          }),
        },
        publicClient: {},
      } as unknown as IntraRollupMigrationDeps
      const migration = new IntraRollupMigrationService(deps)
      await expect(
        migration.migrate({
          account: { getAddress: () => AztecAddress.fromBigIntUnsafe(12n) } as never,
          amount: 20n,
          nonceForDay: () => 0,
          broadcastSipa,
          ...(sponsored ? { sponsor: async () => ({} as never) } : {}),
        }),
      ).rejects.toBe(accepted)
      expect(broadcastSipa).toHaveBeenCalledOnce()
      expect(exit).toHaveBeenCalledOnce()
      expect(exit.mock.calls[0][0].withdrawal?.tuple).toBe(source)
    },
  )
})
