// The card Vault contract (zkmoney-card contracts/vault). The wallet loads its artifact at run time, so the card adds
// nothing to the bundle of screens that do not use it (NFR "Wallet load"). Each method gives the call. The caller
// sends it through the wallet's usual path: a call that moves Oxide tokens goes through the pool sender.
import type { ContractArtifact } from "@aztec-labs/aztec.js/abi"
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Contract, type ContractFunctionInteraction } from "@aztec-labs/aztec.js/contracts"
import type { Wallet } from "@aztec-labs/aztec.js/wallet"

/** USD cents to Oxide token units (18 decimals). */
export const UNIT_PER_CENT = 10n ** 16n

export type VaultState = {
  /** Deposited funds in the Vault, in cents. Not all of it is withdrawable now: see the Card System's answer. */
  available: bigint
  /** Card credit, in cents. Card purchases only; never withdrawable. */
  cardCredit: bigint
  activeCard: bigint
  locked: boolean
  blocked: boolean
  txnCap: bigint
  dayCap: bigint
  pendingWithdrawal: { cents: bigint; requestedAt: bigint }
}

const big = (value: unknown) => BigInt(value as bigint)

export class CardVault {
  readonly contract: Contract
  readonly holder: AztecAddress

  private constructor(contract: Contract, holder: AztecAddress) {
    this.contract = contract
    this.holder = holder
  }

  static at(address: AztecAddress, artifact: ContractArtifact, wallet: Wallet, holder: AztecAddress): CardVault {
    return new CardVault(Contract.at(address, artifact, wallet), holder)
  }

  private async read(method: string, args: unknown[] = []): Promise<unknown> {
    const { result } = await this.contract.methods[method](...args).simulate({
      from: this.holder,
      additionalScopes: [this.contract.address],
    })
    return result
  }

  /** The Vault's state from the user's own PXE: no Labs service takes part. */
  async state(): Promise<VaultState> {
    const state = (await this.read("get_state")) as Record<string, unknown>
    const settings = (await this.read("get_settings")) as Record<string, unknown>
    const withdrawal = (await this.read("get_withdrawal")) as Record<string, unknown>
    return {
      available: big(state.available),
      cardCredit: big(state.card_credit),
      activeCard: big(state.active_card),
      locked: big(state.locked_at) !== 0n,
      blocked: big(state.blocked_at) !== 0n,
      txnCap: big(settings.txn_cap),
      dayCap: big(settings.day_cap),
      pendingWithdrawal: { cents: big(withdrawal.amount), requestedAt: big(withdrawal.requested_at) },
    }
  }

  addCard(card: bigint): ContractFunctionInteraction {
    return this.contract.methods.add_card(card)
  }
  /** Needs an authwit for the token transfer from the holder to the Vault. */
  deposit(cents: bigint, authwitNonce: bigint): ContractFunctionInteraction {
    return this.contract.methods.deposit(cents, authwitNonce)
  }
  lock(): ContractFunctionInteraction {
    return this.contract.methods.lock()
  }
  unlock(): ContractFunctionInteraction {
    return this.contract.methods.unlock()
  }
  setCaps(txnCapCents: bigint, dayCapCents: bigint): ContractFunctionInteraction {
    return this.contract.methods.set_caps(txnCapCents, dayCapCents)
  }
  /** The fast withdrawal, with the Card System's co-signature from `POST /card/withdrawals`. */
  withdrawCosigned(cents: bigint, nonce: bigint, expiry: bigint, signature: bigint[]): ContractFunctionInteraction {
    return this.contract.methods.withdraw_cosigned(cents, nonce, expiry, signature)
  }
  /** The independent withdrawal: request now, then `withdraw` after 42 days, with no Labs service. */
  requestWithdrawal(cents: bigint): ContractFunctionInteraction {
    return this.contract.methods.request_withdrawal(cents)
  }
  withdraw(): ContractFunctionInteraction {
    return this.contract.methods.withdraw()
  }
  /** After an account address change, hand control of the Vault to the account's new address. */
  setHolder(next: AztecAddress): ContractFunctionInteraction {
    return this.contract.methods.set_holder(next)
  }
}
