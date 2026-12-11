// `VaultChain` over the Aztec Vault contract. This class maps the port's calls to the Vault's functions and
// their arguments. A `VaultContracts` runs the calls; `aztecVaultContracts.ts` is the one over aztec.js.
//
// ABI source: the Card System's compiled artifact `contracts/target/vault-Vault.json` (Card System repo) and
// its decisions in `impl-notes/contracts.md`. Amounts are cents everywhere, except `token_balance_hint` in
// token base units: one cent is `UNITS_PER_CENT` base units (C-6).
import { WalletError } from "@obsidion/core/errors"
import type {
  DeployVault,
  VaultChain,
  VaultKeys,
  VaultPolicy,
  VaultView,
  WithdrawCosignature,
} from "./vaultChain"

/** Token base units in one cent. */
export const UNITS_PER_CENT = 10n ** 16n

export type VaultMethod =
  | "configure"
  | "set_policy"
  | "add_card"
  | "withdraw_fast"
  | "request_withdrawal"
  | "complete_withdrawal"
  | "repay_shortfall"
  | "set_controller"
  | "set_cosigner"
  | "set_locker"
  | "recover_control"

export type VaultViewMethod =
  | "get_control"
  | "get_config"
  | "get_policy_count"
  | "get_policy"
  | "has_card"
  | "get_retired"
  | "get_credit"
  | "get_shortfall"
  | "get_withdrawal_count"
  | "get_withdrawal"

/**
 * One Vault program: the values a Vault is initialized with, and the compiled contract class. A Vault's address
 * depends on them, so a scan for Vaults tries each program. The current one comes from `GET /config`.
 */
export interface VaultProgram {
  token: string
  batcher: string
  signerRegistry: string
  /** The most token base units one Vault transfer moves. Part of the Vault address. */
  maxTransferUnits: bigint
  /** Names the compiled Vault artifact of this program. */
  artifactId: string
}

/** Runs Vault calls. `args` are in ABI order; an address is a hex string and a `[u8;32]` is 32 numbers. */
export interface VaultContracts {
  /** The address that `deploy` gives: from the class, the salt, the keys of the secret and the initializer hash. */
  addressOf(keys: VaultKeys, program: VaultProgram, constructorArgs: unknown[]): Promise<string>
  /**
   * Registers the Vault's keys from its secret, then deploys it with `universalDeploy`. One batch transaction
   * holds the constructor and `configure(configureArgs)`.
   */
  deploy(
    keys: VaultKeys,
    program: VaultProgram,
    constructorArgs: unknown[],
    configureArgs: unknown[],
  ): Promise<string>
  /** Whether the Vault contract exists on chain. */
  isDeployed(address: string): Promise<boolean>
  /**
   * Sends a controller function from the cardholder's account with `additionalScopes: [vault]`. A call that
   * moves tokens (`withdraw_fast`, `complete_withdrawal`, `repay_shortfall`) takes the Oxide pool's two-pass
   * enclave flow, which the wallet's `buildTeeOperation` runs.
   */
  send(
    address: string,
    program: VaultProgram,
    method: VaultMethod,
    args: unknown[],
    opts: { movesTokens: boolean },
  ): Promise<void>
  /** Runs a utility function with the Vault in scope. */
  view(
    address: string,
    program: VaultProgram,
    keys: VaultKeys,
    method: VaultViewMethod,
    args: unknown[],
  ): Promise<unknown>
  /** The Vault's token balance in base units, from the account's notes in the Vault's scope. */
  tokenBalance(address: string, program: VaultProgram, keys: VaultKeys): Promise<bigint>
  /** A plain private token transfer from the cardholder's account to the Vault, in base units. */
  transferToVault(address: string, program: VaultProgram, baseUnits: bigint): Promise<void>
}

/** The values the cardholder chooses for every Vault, and the programs. */
export interface AztecVaultConfig {
  cosigner: { x: bigint; y: bigint }
  /** The key that may lock the Vault when the Card System asks. */
  locker: { x: bigint; y: bigint }
  /** The current program first, then older ones. */
  programs: VaultProgram[]
}

const bytes32 = (hex: string): number[] => {
  const b = Buffer.from(hex.replace(/^0x/, "").padStart(64, "0"), "hex")
  if (b.length !== 32) throw new WalletError("card.chainFailed", "a signature half is not 32 bytes")
  return [...b]
}

export class AztecVaultChain implements VaultChain {
  /** The program of each Vault found or deployed, by address. */
  private readonly programOf = new Map<string, VaultProgram>()

  constructor(
    private readonly contracts: VaultContracts,
    private readonly config: AztecVaultConfig,
  ) {}

  private get current(): VaultProgram {
    return this.config.programs[0]
  }

  private program(address: string): VaultProgram {
    return this.programOf.get(address) ?? this.current
  }

  /** `constructor(token, batcher, signer_registry, max_transfer_units, recovery_x, recovery_y)`: the controller is the sender. */
  private constructorArgs(keys: VaultKeys, p: VaultProgram) {
    return [
      p.token,
      p.batcher,
      p.signerRegistry,
      p.maxTransferUnits,
      keys.recoveryKey.x,
      keys.recoveryKey.y,
    ]
  }

  /** `configure(per_txn_cap, per_day_cap, cosigner_x, cosigner_y, locker_x, locker_y)`: controller only, once. */
  private configureArgs(caps: { perTxnCap: bigint; perDayCap: bigint }) {
    const c = this.config
    return [caps.perTxnCap, caps.perDayCap, c.cosigner.x, c.cosigner.y, c.locker.x, c.locker.y]
  }

  addressOf(keys: VaultKeys) {
    return this.contracts.addressOf(keys, this.current, this.constructorArgs(keys, this.current))
  }

  async deploy(v: DeployVault) {
    const keys = { secret: v.secret, recoveryKey: v.recoveryKey }
    const address = await this.contracts.deploy(
      keys,
      this.current,
      this.constructorArgs(keys, this.current),
      this.configureArgs(v.policy),
    )
    this.programOf.set(address, this.current)
    return { address }
  }

  /** Tries each program, the current one first. */
  private async find(
    keys: VaultKeys,
  ): Promise<{ address: string; program: VaultProgram } | undefined> {
    for (const program of this.config.programs) {
      const address = await this.contracts.addressOf(
        keys,
        program,
        this.constructorArgs(keys, program),
      )
      if (await this.contracts.isDeployed(address)) {
        this.programOf.set(address, program)
        return { address, program }
      }
    }
    return undefined
  }

  async read(keys: VaultKeys, probeCards: bigint[] = []): Promise<VaultView | undefined> {
    const found = await this.find(keys)
    if (found === undefined) return undefined
    const { address, program } = found
    const view = <T>(m: VaultViewMethod, ...args: unknown[]) =>
      this.contracts.view(address, program, keys, m, args) as Promise<T>
    type Policy = {
      effective_from: bigint
      per_txn_cap: bigint
      per_day_cap: bigint
      locked: boolean
    }
    const [control, count, credit, shortfall, withdrawalCount, balance] = await Promise.all([
      view<{ controller: bigint | string }>("get_control"),
      view<bigint | number>("get_policy_count"),
      view<bigint>("get_credit"),
      view<bigint>("get_shortfall"),
      view<bigint | number>("get_withdrawal_count"),
      this.contracts.tokenBalance(address, program, keys),
    ])
    const policy = await view<Policy>("get_policy", Number(count) - 1)
    const cards: bigint[] = []
    const retired: VaultView["retired"] = []
    for (const h of probeCards) {
      if (await view<boolean>("has_card", h)) cards.push(h)
      const r = await view<{ exists: boolean; value: bigint }>("get_retired", h)
      if (r.exists) retired.push({ cardHash: h, retiredAt: BigInt(r.value) })
    }
    const withdrawals: VaultView["withdrawals"] = []
    for (let n = 0; n < Number(withdrawalCount); n++) {
      const w = await view<{ amount: bigint; requested_at: bigint; done: boolean }>(
        "get_withdrawal",
        n,
      )
      if (!w.done)
        withdrawals.push({ amount: BigInt(w.amount), requestedAt: BigInt(w.requested_at) })
    }
    const cents = balance / UNITS_PER_CENT
    return {
      address,
      controller: `0x${BigInt(control.controller).toString(16)}`,
      policy: {
        effectiveFrom: BigInt(policy.effective_from),
        perTxnCap: BigInt(policy.per_txn_cap),
        perDayCap: BigInt(policy.per_day_cap),
        locked: policy.locked,
      },
      cards,
      retired,
      credit: BigInt(credit),
      shortfall: BigInt(shortfall),
      // The chain has no separate "final" balance: the PXE reads the notes it has synced.
      tokensLatest: cents,
      tokensFinal: cents,
      withdrawals,
      l2Time: 0n,
    }
  }

  /** A plain private transfer to the Vault address. */
  deposit(address: string, amount: bigint) {
    return this.contracts.transferToVault(address, this.program(address), amount * UNITS_PER_CENT)
  }

  /** `set_policy(per_txn_cap, per_day_cap, locked, signer_registry)`. The registry stays the one in force. */
  setPolicy(address: string, p: VaultPolicy) {
    return this.contracts.send(
      address,
      this.program(address),
      "set_policy",
      [p.perTxnCap, p.perDayCap, p.locked, this.program(address).signerRegistry],
      {
        movesTokens: false,
      },
    )
  }

  /** `add_card(card_hash, retire_hash)`: 0 retires nothing. */
  addCard(address: string, cardHash: bigint, retireHash: bigint) {
    return this.contracts.send(address, this.program(address), "add_card", [cardHash, retireHash], {
      movesTokens: false,
    })
  }

  /** `withdraw_fast(amount_cents, recipient, nonce, expires_at, sig_s, sig_e)` */
  withdrawFast(
    address: string,
    w: { amount: bigint; recipient: string; cosignature: WithdrawCosignature },
  ) {
    const { nonce, expiresAt, signature } = w.cosignature
    return this.contracts.send(
      address,
      this.program(address),
      "withdraw_fast",
      [w.amount, w.recipient, nonce, expiresAt, bytes32(signature.s), bytes32(signature.e)],
      { movesTokens: true },
    )
  }

  /** `request_withdrawal(amount_cents)` */
  requestWithdrawal(address: string, amount: bigint) {
    return this.contracts.send(address, this.program(address), "request_withdrawal", [amount], {
      movesTokens: false,
    })
  }

  /**
   * `complete_withdrawal(n, recipient, token_balance_hint)`, 42 days after the request. The hint is the
   * Vault's token balance in base units.
   */
  async completeWithdrawal(address: string, keys: VaultKeys, n: number, recipient: string) {
    const hint = await this.contracts.tokenBalance(address, this.program(address), keys)
    await this.contracts.send(
      address,
      this.program(address),
      "complete_withdrawal",
      [n, recipient, hint],
      {
        movesTokens: true,
      },
    )
  }

  /** `repay_shortfall(amount_cents)` */
  repayShortfall(address: string, amount: bigint) {
    return this.contracts.send(address, this.program(address), "repay_shortfall", [amount], {
      movesTokens: true,
    })
  }

  /** `set_controller(new_controller)` */
  setController(address: string, newController: string) {
    return this.contracts.send(address, this.program(address), "set_controller", [newController], {
      movesTokens: false,
    })
  }

  /** `set_cosigner(x, y)` */
  setCosigner(address: string, key: { x: bigint; y: bigint }) {
    return this.contracts.send(address, this.program(address), "set_cosigner", [key.x, key.y], {
      movesTokens: false,
    })
  }

  /** `set_locker(x, y)` */
  setLocker(address: string, key: { x: bigint; y: bigint }) {
    return this.contracts.send(address, this.program(address), "set_locker", [key.x, key.y], {
      movesTokens: false,
    })
  }

  /** `recover_control(new_controller, nonce, sig_s, sig_e)`: anyone may send it. */
  recoverControl(
    address: string,
    r: { newController: string; nonce: bigint; signature: { s: Buffer; e: Buffer } },
  ) {
    return this.contracts.send(
      address,
      this.program(address),
      "recover_control",
      [r.newController, r.nonce, [...r.signature.s], [...r.signature.e]],
      { movesTokens: false },
    )
  }
}
