// `VaultChain` over the Card System dev stack's fake L2 HTTP API (its `dev_main.ts` header lists the routes).
// The fake L2 mines and finalizes on request, so this class also offers `mine` and `finalize`.
import { fakeVaultAddress } from "./cardKeys"
import { WalletError } from "@obsidion/core/errors"
import type {
  DeployVault,
  VaultKeys,
  VaultChain,
  VaultPolicy,
  VaultView,
  WithdrawCosignature,
} from "./vaultChain"

type Json = Record<string, unknown>

export class FakeL2Chain implements VaultChain {
  /**
   * `autoMine` mines a block after each write, so each method resolves once its transaction is included, as
   * the port says. Finality stays explicit: call `finalize`.
   */
  constructor(
    private readonly origin: string,
    private readonly fetchFn: typeof fetch = fetch,
    private readonly autoMine = true,
  ) {}

  private async write(path: string, body: Json) {
    await this.call("POST", path, body)
    if (this.autoMine) await this.mine()
  }

  private async call(method: "GET" | "POST", path: string, body?: Json): Promise<Json> {
    const res = await this.fetchFn(`${this.origin}${path}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body:
        body === undefined
          ? undefined
          : JSON.stringify(body, (_k, v) => (typeof v === "bigint" ? String(v) : v)),
    })
    const out = parseJson(await res.text())
    if (!res.ok)
      throw new WalletError(
        "card.chainFailed",
        `${method} ${path} ${res.status} ${String(out.error ?? "")}`,
      )
    return out
  }

  async addressOf(keys: VaultKeys) {
    return fakeVaultAddress(keys.secret)
  }

  async deploy(v: DeployVault) {
    const address = fakeVaultAddress(v.secret)
    await this.write("/vaults", {
      address,
      secret: v.secret,
      controller: v.controller,
      perTxnCap: v.policy.perTxnCap,
      perDayCap: v.policy.perDayCap,
    })
    return { address }
  }

  async read({ secret }: VaultKeys): Promise<VaultView | undefined> {
    const address = fakeVaultAddress(secret)
    try {
      return parseVault(
        await this.call("GET", `/vaults/${address}?secret=${encodeURIComponent(secret)}`),
      )
    } catch (e) {
      // The fake L2 answers a missing Vault with an error whose text names it.
      if (e instanceof WalletError && /no vault|wrong Vault keys/.test(e.detail ?? ""))
        return undefined
      throw e
    }
  }

  async deposit(address: string, amount: bigint) {
    await this.write(`/vaults/${address}/deposit`, { amount })
  }

  async setPolicy(address: string, p: VaultPolicy) {
    await this.write(`/vaults/${address}/policy`, { ...p })
  }

  async addCard(address: string, cardHash: bigint, retireHash: bigint) {
    await this.write(`/vaults/${address}/card`, { cardHash, retireHash })
  }

  async withdrawFast(
    address: string,
    w: { amount: bigint; recipient: string; cosignature: WithdrawCosignature },
  ) {
    await this.write(`/vaults/${address}/withdraw-fast`, {
      amount: w.amount,
      nonce: w.cosignature.nonce,
      expiresAt: w.cosignature.expiresAt,
    })
  }

  async requestWithdrawal(address: string, amount: bigint) {
    await this.write(`/vaults/${address}/request-withdrawal`, { amount })
  }

  async repayShortfall(address: string, amount: bigint) {
    await this.write(`/vaults/${address}/repay`, { amount })
  }

  async setController(address: string, newController: string) {
    await this.write(`/vaults/${address}/set-controller`, { controller: newController })
  }

  async recoverControl(address: string, r: { newController: string; nonce: bigint }) {
    // The fake L2 does not check the signature.
    await this.write(`/vaults/${address}/recover-control`, {
      controller: r.newController,
      nonce: r.nonce,
    })
  }

  /** Puts the pending transactions in a block. Only the fake L2 has this. */
  async mine() {
    await this.call("POST", "/mine", {})
  }

  /** Makes every mined block final. Only the fake L2 has this. */
  async finalize() {
    await this.call("POST", "/finalize", {})
  }

  /** Sets the chain's view of an account: its L2 address and passkeys, for the User Gateway's sign-in. */
  async setAccount(a: { oxideAccount: string; l2Address: string; passkeys: JsonWebKey[] }) {
    await this.call("POST", "/accounts", a)
  }
}

function parseVault(j: Json): VaultView {
  const policies = j.policies as {
    effectiveFrom: string
    perTxnCap: string
    perDayCap: string
    locked: boolean
  }[]
  const p = policies[policies.length - 1]
  return {
    address: String(j.address),
    controller: String(j.controller),
    policy: {
      effectiveFrom: BigInt(p.effectiveFrom),
      perTxnCap: BigInt(p.perTxnCap),
      perDayCap: BigInt(p.perDayCap),
      locked: p.locked,
    },
    cards: (j.cards as string[]).map(BigInt),
    retired: (j.retired as { cardHash: string; retiredAt: string }[]).map((r) => ({
      cardHash: BigInt(r.cardHash),
      retiredAt: BigInt(r.retiredAt),
    })),
    credit: BigInt(String(j.credit)),
    shortfall: BigInt(String(j.shortfall)),
    tokensLatest: BigInt(String(j.tokensLatest)),
    tokensFinal: BigInt(String(j.tokensFinal)),
    withdrawals: (j.withdrawals as { amount: string; requestedAt: string }[]).map((w) => ({
      amount: BigInt(w.amount),
      requestedAt: BigInt(w.requestedAt),
    })),
    l2Time: BigInt(String(j.l2Time)),
  }
}

/** A parser: a reply that is not a JSON object has no fields. */
function parseJson(text: string): Json {
  try {
    const v: unknown = JSON.parse(text)
    return typeof v === "object" && v !== null ? (v as Json) : {}
  } catch {
    return {}
  }
}
