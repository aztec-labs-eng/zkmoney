// The port between the Card client and a Vault chain. Amounts are cents. The chain implementations are
// `FakeL2Chain` (the Card System's dev stack) and `AztecVaultChain` (the Vault contract, a typed stub).

export interface VaultPolicy {
  perTxnCap: bigint
  perDayCap: bigint
  locked: boolean
}

/** What the app reads from a Vault with its keys. */
export interface VaultView {
  address: string
  controller: string
  /** The newest policy, which takes effect after the policy delay. */
  policy: VaultPolicy & { effectiveFrom: bigint }
  cards: bigint[]
  retired: { cardHash: bigint; retiredAt: bigint }[]
  credit: bigint
  shortfall: bigint
  tokensLatest: bigint
  tokensFinal: bigint
  withdrawals: { amount: bigint; requestedAt: bigint }[]
  l2Time: bigint
}

export interface DeployVault {
  secret: string
  controller: string
  recoveryKey: { x: bigint; y: bigint }
  policy: Omit<VaultPolicy, "locked">
}

/** A co-signature from the Card System for `withdraw_fast`. */
export interface WithdrawCosignature {
  nonce: bigint
  expiresAt: bigint
  signature: { s: string; e: string }
}

/** What a Vault's address depends on: its secret and its recovery key. */
export interface VaultKeys {
  secret: string
  recoveryKey: { x: bigint; y: bigint }
}

export interface VaultChain {
  /** The Vault address that the keys give. */
  addressOf(keys: VaultKeys): Promise<string>
  /** Deploys the Vault. */
  deploy(vault: DeployVault): Promise<{ address: string }>
  /**
   * Reads the Vault, or `undefined` when none is deployed for the keys. The Vault cannot list its cards, so
   * `cards` and `retired` hold those of `probeCards` that the Vault has.
   */
  read(keys: VaultKeys, probeCards?: bigint[]): Promise<VaultView | undefined>
  /** Sends a private token transfer from the account to the Vault. */
  deposit(address: string, amount: bigint): Promise<void>
  /** `set_policy`: takes effect after the policy delay. */
  setPolicy(address: string, policy: VaultPolicy): Promise<void>
  /** `add_card`: stores the card hash and, when `retireHash` is not 0, retires that card. */
  addCard(address: string, cardHash: bigint, retireHash: bigint): Promise<void>
  /** `withdraw_fast`: needs the Card System's co-signature. */
  withdrawFast(
    address: string,
    w: { amount: bigint; recipient: string; cosignature: WithdrawCosignature },
  ): Promise<void>
  /** `request_withdrawal`: the independent exit, which `complete_withdrawal` finishes 42 days later. */
  requestWithdrawal(address: string, amount: bigint): Promise<void>
  /** `repay_shortfall`: sends `amount` tokens to the Batcher. */
  repayShortfall(address: string, amount: bigint): Promise<void>
  /** `set_controller`: moves control to a new account address. */
  setController(address: string, newController: string): Promise<void>
  /** `recover_control`: anyone sends it, with a signature by the recovery key. */
  recoverControl(
    address: string,
    r: { newController: string; nonce: bigint; signature: { s: Buffer; e: Buffer } },
  ): Promise<void>
}
