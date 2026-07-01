import { AztecAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import type { Wallet } from "@aztec/aztec.js/wallet"
import type { TokenService } from "@obsidion/sdk"

/**
 * Params printed by the off-device `@obsidion/sdk` `u9:fund` script. All values are
 * strings so they survive JSON copy/paste from the terminal into the phone panel.
 */
export interface U9StoreParams {
  leafIndex: string
  amount: string
  recipient: string
  messageSecret: string
}

/** Loose runtime validation of a pasted params blob (before any contract call). */
export function parseU9StoreParams(raw: string): U9StoreParams {
  const obj = JSON.parse(raw) as Record<string, unknown>
  for (const key of ["leafIndex", "amount", "recipient", "messageSecret"] as const) {
    if (typeof obj[key] !== "string" || (obj[key] as string).length === 0) {
      throw new Error(`U9 params: missing or non-string "${key}"`)
    }
  }
  return obj as unknown as U9StoreParams
}

/**
 * Records a direct-`TEEPortal.deposit` funding into THIS PXE by running
 * `store_unclaimed_deposit` as the recipient. This is the phone-side half of the U9
 * smoke; the L1 deposit half runs off-device in `scripts/u9-fund-live.ts`.
 *
 * The call is a `.simulate()` (no tx, no gas, no proving): the contract verifies the
 * L1->L2 message membership against this PXE's synced view, then writes the
 * UnclaimedDeposit capsule under `account`'s scope. The next transfer lazily consumes
 * it. It MUST run here (recipient's PXE) — that is the whole reason the smoke can't
 * reuse oxide's `ops:mint-and-deposit`.
 *
 * Mirrors the sandbox reference `l1DepositAndClaimPrivateBalance`
 * (`packages/sdk/test/utils/assertedTokenOxideSandbox.ts`).
 */
export async function storeUnclaimedDepositSmoke(
  tokenService: TokenService,
  wallet: Wallet,
  account: AztecAddress,
  params: U9StoreParams,
): Promise<void> {
  const recipient = AztecAddress.fromString(params.recipient)
  if (!recipient.equals(account)) {
    throw new Error(
      `U9 params recipient ${recipient.toString()} != this account ${account.toString()}. ` +
        "The deposit was funded for a different address — re-run u9:fund with this phone's L2 address.",
    )
  }
  const tokenContract = await tokenService.getTokenContract()
  await tokenContract
    .withWallet(wallet)
    .methods.store_unclaimed_deposit(
      new Fr(BigInt(params.leafIndex)),
      BigInt(params.amount),
      recipient,
      {
        message_secret: Fr.fromString(params.messageSecret),
      },
    )
    .simulate({ from: recipient })
}
