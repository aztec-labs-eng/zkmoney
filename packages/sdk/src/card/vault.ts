import {
  cardFastWithdrawalArgs,
  type CardFastWithdrawal,
  type CardNativeKey,
} from "./fastWithdrawal.js"
import { Contract } from "@aztec-labs/aztec.js/contracts"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { getContractClassFromArtifact } from "@aztec-labs/stdlib/contract"
import type { BaseWallet } from "@aztec-labs/wallet-sdk/base-wallet"

/** Deployment artifacts are resolved by the wallet's pinned manifest, never a bundled sample class. */
export async function openCardVault(
  wallet: BaseWallet,
  address: AztecAddress,
  artifact: ContractArtifact,
  expectedClassId: Fr,
) {
  const actual = await getContractClassFromArtifact(artifact)
  if (!actual.id.equals(expectedClassId)) throw new Error("card_vault_class_mismatch")
  const contract = Contract.at(address, artifact, wallet)
  const call = (method: string, ...args: unknown[]) => {
    const entry = contract.methods[method]
    if (!entry) throw new Error("card_vault_method_missing")
    return entry(...args)
  }
  const positive = (amount: bigint) => {
    if (amount <= 0n || amount >= 1n << 128n) throw new Error("card_amount_out_of_range")
    return amount
  }
  return {
    address,
    /** The contract enforces credential admission. A gateway credential check cannot replace it. */
    deposit: (amount: bigint, authwitNonce: Fr, validThrough: bigint) =>
      call("deposit", positive(amount), authwitNonce, validThrough),
    fastWithdrawal: (intent: CardFastWithdrawal, key: CardNativeKey, signature: Uint8Array) => {
      if (!intent.vault.equals(address)) throw new Error("card_withdrawal_wrong_vault")
      return call("withdraw_fast", ...cardFastWithdrawalArgs(intent, key, signature))
    },
    requestWithdrawal: (ceiling: bigint) => call("request_withdraw", positive(ceiling)),
    collectWithdrawal: (id: Fr, amount: bigint) => call("collect_withdraw", id, positive(amount)),
    cancelWithdrawal: (id: Fr) => call("cancel_withdraw", id),
    changeController: (next: AztecAddress) => call("set_cardholder", next),
  }
}
