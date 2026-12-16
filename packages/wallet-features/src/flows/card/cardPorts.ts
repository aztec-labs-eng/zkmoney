/**
 * What the card flows run over. A port is a small interface that the web wallet, a Node driver and the
 * tests each fill: the flows import no browser global and no PXE, so one run of them is the same code
 * in each. The Card System's API client is front-core's `CardApiClient`.
 */
import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { BindProof, CardApiClient, NotificationEvent } from "@obsidion/front-core/headless"
import type { FoundVault, VaultHandle, VaultView } from "@obsidion/sdk"

/** The account that signs the bind of the card auth key. */
export interface CardAuthSigner {
  /** The L2 address, 0x-hex. */
  readonly account: string
  /** The account's master secret, which the card auth key and every Vault key derive from. */
  masterSecret(): Promise<Fr>
  /**
   * Signs the field `bindFieldOf(cardBindMessage(...))` with the account's signing key, and returns
   * the proof that the server's account verifier checks.
   */
  signBind(field: bigint): Promise<BindProof>
}

/** The coordinates of one Vault transaction's result. */
export interface TxResult {
  txHash: string
}

/** The Vault side: the user's PXE, passkey signer and TEE signer, behind the Vault calls. */
export interface CardChain {
  /** The token's single-move cap, in base units. */
  maxNoteAmount(): Promise<bigint>
  /** The L2 clock, in unix seconds. */
  l2Now(): Promise<bigint>
  /** Every Vault of the account that the chain shows, under every release (recovery). */
  scan(): Promise<FoundVault[]>
  /** The Vault of `index` under the current release, before it exists. */
  handle(index: number): Promise<VaultHandle>
  /** Registers the Vault with the PXE: keys, class and the Card System as a note sender. */
  register(vault: VaultHandle): Promise<void>
  createAndFund(vault: VaultHandle, units: bigint): Promise<TxResult>
  topUp(vault: VaultHandle, units: bigint): Promise<TxResult>
  withdraw(
    vault: VaultHandle,
    permit: {
      amount: bigint
      nonce: string
      expiry: number
      signature: { r: string; s: string }
    },
  ): Promise<TxResult>
  requestExit(vault: VaultHandle, units: bigint): Promise<TxResult>
  completeExit(vault: VaultHandle, units: bigint): Promise<TxResult>
  addCardCosigned(
    vault: VaultHandle,
    permit: {
      cardId: string
      replacedCardId?: string | null
      nonce: string
      expiry: number
      signature: { r: string; s: string }
    },
  ): Promise<TxResult>
  setCaps(vault: VaultHandle, caps: { perTxnCents: bigint; perDayCents: bigint }): Promise<TxResult>
  /** Takes control of the Vault for this account with the recovery key (DP-8); applies after the user-change delay. */
  recoverController(vault: VaultHandle, nonce: bigint): Promise<TxResult>
  readState(vault: VaultHandle): Promise<VaultView>
}

export interface CardDeps {
  api: CardApiClient
  chain: CardChain
  auth: CardAuthSigner
  /** Unix milliseconds. */
  now(): number
  /** Waits `ms`. A test passes an instant wait. */
  sleep(ms: number): Promise<void>
  /** Token base units per US cent: the Vault config's `unitsPerCent`. */
  unitsPerCent: bigint
  /** Records the card facts for the bell. Optional: a driver has no bell. */
  notify?(events: NotificationEvent[]): Promise<void>
}
