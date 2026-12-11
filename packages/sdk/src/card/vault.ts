/**
 * The client of a card Vault (zk.money Card System, `contracts/vault`). It sends the controller's calls and reads the
 * Vault's notes through the utility getters. It knows the Vault ABI and nothing else: the Aztec wallet, the artifact
 * and the token reach it through `VaultAccessDeps`.
 *
 * Amounts in calls, caps and card credit are US cents. Token amounts are cents times `UNIT_PER_CENT`.
 */

/** Token base units in one US cent (`UNIT_PER_CENT` in the Vault contract). */
export const VAULT_UNIT_PER_CENT = 10_000_000_000_000_000n

/** The 42 days that an independent withdrawal waits (`INDEPENDENT_WITHDRAW_DELAY`), in seconds. */
export const INDEPENDENT_WITHDRAW_DELAY_S = 42 * 86_400

export const centsToTokenUnits = (cents: bigint) => cents * VAULT_UNIT_PER_CENT

export type VaultPolicy = {
  version: number
  effectiveFrom: bigint
  txnCap: bigint
  dayCap: bigint
  locked: boolean
  registry: string
}

export type VaultCard = { index: number; card: bigint; effectiveFrom: bigint }

/** An entry of the Co-signer Registry, as `withdraw_cosigned` takes it. */
export type VaultCosigner = { keyX: bigint; keyY: bigint; expiresAt: bigint }

export type VaultCosignedWithdrawal = {
  amountCents: bigint
  nonce: bigint
  expiry: bigint
  /** The co-signature as hex, as the Vault Manager returns it. */
  signature: string
  cosigner: VaultCosigner
}

export type VaultAmounts = { cardCredit: bigint; shortfall: bigint; repaid: bigint }

/** The token balance of the Vault in base units: at the newest final block and at the PXE's latest block. */
export type VaultBalances = { final: bigint; latest: bigint }

/** One call of a contract method, as aztec.js builds it. */
type VaultCall = {
  send(options: unknown): Promise<unknown>
  simulate(options: unknown): Promise<{ result: unknown }>
}

/** The shape of an aztec.js `Contract` that the client uses. */
export type VaultContract = {
  methods: Record<string, (...args: unknown[]) => VaultCall>
}

export type VaultAccessDeps = {
  /** The Vault's address as a string. */
  address: string
  contract: VaultContract
  /** The options of each send and read: the cardholder's account and the Vault's key scope. */
  callOptions: unknown
  /** The Vault's token balance. */
  balances: () => Promise<VaultBalances>
  /** A plain token transfer of `units` to the Vault. A deposit writes no Vault note. */
  transfer: (units: bigint) => Promise<void>
  /** The `[Field; 4]` limbs of a hex co-signature. */
  signatureLimbs: (signature: string) => unknown
}

/** What the card flows need from one Vault. */
export type VaultAccess = {
  address: string
  /** Lists a card and makes it the active card. */
  addCard(index: number, cardKey: bigint): Promise<void>
  /** Writes the next policy version with the lock set or cleared and the other fields kept. */
  setLock(locked: boolean): Promise<void>
  withdrawCosigned(w: VaultCosignedWithdrawal): Promise<void>
  /** Starts an independent withdrawal that the app pays after `INDEPENDENT_WITHDRAW_DELAY_S`. */
  requestWithdrawal(id: bigint, amountCents: bigint): Promise<void>
  /** Funds the Vault with a token transfer of `cents` US cents. */
  fund(cents: bigint): Promise<void>
  policy(version: number): Promise<VaultPolicy | undefined>
  newestPolicy(): Promise<VaultPolicy>
  card(index: number): Promise<VaultCard | undefined>
  cards(): Promise<VaultCard[]>
  amounts(): Promise<VaultAmounts>
  pendingWithdrawals(): Promise<bigint>
  balances(): Promise<VaultBalances>
}

/**
 * What the flows need to find, deploy and open the Vault of a secret and salt. The browser implementation builds the
 * Vault instance from the artifact, registers it with the PXE and deploys it from the account.
 */
export type VaultHost = {
  /** Whether the Vault of `secretKey` and `salt` is deployed. Recovery scans indexes with it. */
  isDeployed(secretKey: bigint, salt: bigint): Promise<boolean>
  /** Deploys the Vault and returns its address. The caller becomes its controller. */
  deploy(secretKey: bigint, salt: bigint): Promise<string>
  open(secretKey: bigint, salt: bigint): Promise<VaultAccess>
  /** The Co-signer Registry entry that checks a co-signature. */
  cosignerEntry(): Promise<VaultCosigner>
}

/** A utility result `(bool, Note)` as aztec.js decodes it. */
type Found = readonly [boolean, Record<string, unknown>]

const big = (v: unknown) => BigInt(v as bigint | number | string)

function policyOf(note: Record<string, unknown>): VaultPolicy {
  return {
    version: Number(note.version),
    effectiveFrom: big(note.effective_from),
    txnCap: big(note.txn_cap),
    dayCap: big(note.day_cap),
    locked: Boolean(note.locked),
    registry: String(note.registry),
  }
}

export function createVaultAccess(deps: VaultAccessDeps): VaultAccess {
  const method = (name: string) => {
    const fn = deps.contract.methods[name]
    if (!fn) throw new Error(`The Vault has no method ${name}`)
    return fn
  }
  const read = async (name: string, ...args: unknown[]) =>
    (await method(name)(...args).simulate(deps.callOptions)).result
  const send = async (name: string, ...args: unknown[]) => {
    await method(name)(...args).send(deps.callOptions)
  }

  const policy = async (version: number) => {
    const [ok, note] = (await read("get_policy", version)) as Found
    return ok ? policyOf(note) : undefined
  }
  const card = async (index: number): Promise<VaultCard | undefined> => {
    const [ok, note] = (await read("get_card", index)) as Found
    return ok
      ? { index, card: big(note.card), effectiveFrom: big(note.effective_from) }
      : undefined
  }
  const newestPolicy = async () => {
    let newest: VaultPolicy | undefined
    for (let version = 0; ; version++) {
      const next = await policy(version)
      if (!next) break
      newest = next
    }
    if (!newest) throw new Error("The Vault has no policy")
    return newest
  }

  return {
    address: deps.address,
    addCard: (index, cardKey) => send("add_card", index, cardKey),
    async setLock(locked) {
      const current = await newestPolicy()
      await send(
        "set_policy",
        current.version,
        current.txnCap,
        current.dayCap,
        locked,
        current.registry,
      )
    },
    withdrawCosigned: (w) =>
      send(
        "withdraw_cosigned",
        w.amountCents,
        w.nonce,
        w.expiry,
        deps.signatureLimbs(w.signature),
        {
          key_x: w.cosigner.keyX,
          key_y: w.cosigner.keyY,
          batcher: 0n,
          expires_at: w.cosigner.expiresAt,
        },
      ),
    requestWithdrawal: (id, amountCents) => send("request_withdrawal", id, amountCents),
    fund: (cents) => deps.transfer(centsToTokenUnits(cents)),
    policy,
    newestPolicy,
    card,
    async cards() {
      const out: VaultCard[] = []
      for (let index = 0; ; index++) {
        const next = await card(index)
        if (!next) return out
        out.push(next)
      }
    },
    async amounts() {
      const [cardCredit, shortfall, repaid] = (await read("get_amounts")) as unknown[]
      return { cardCredit: big(cardCredit), shortfall: big(shortfall), repaid: big(repaid) }
    },
    async pendingWithdrawals() {
      return big(await read("get_pending_withdrawals"))
    },
    balances: deps.balances,
  }
}
