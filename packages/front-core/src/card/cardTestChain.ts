/**
 * The test-environment L2 of the card tab. It has the same `CardChain` port as the chain path, but
 * each chain step is a call to a dev route of the Card System's test stack, whose Vaults exist only
 * in its memory. The wallet still computes each Vault's instance and address, and registers it, as
 * on chain. It only does not deploy it.
 */
import { CardApiError, createCardApi, type CardApi } from "./cardApi"
import type { CardChain, VaultChainState, VaultHandle } from "./cardClient"
import { centsOf, unitsOf } from "./cardMath"
import { CardTestModeError, type SimPost } from "./cardSim"

const ZERO = `0x${"0".repeat(64)}`

export interface TestChainDeps {
  /** The same Vault derivation as the chain path: keys, instance and address. */
  vaultAt: CardChain["vaultAt"]
  unitsPerCent: bigint
  cardApiUrl: string
  /** `POST` to a route of the test stack, with the sim token. */
  post: SimPost
  /** The program's default caps and the exit delay, as the test stack runs them. */
  program: { perTxnCap: bigint; perDayCap: bigint; exitDelay: bigint }
  /** The most one transfer moves, in cents. Absent: no limit. */
  maxNoteCents?: bigint
  /** Unix seconds. The test stack keeps wall-clock time. */
  now: () => number
  fetch?: typeof fetch
}

/** A `CardChain` over the test stack's dev routes. */
export function createTestChain(deps: TestChainDeps): CardChain {
  const { unitsPerCent, post, program } = deps
  const apis = new Map<string, CardApi>()
  const apiOf = (v: VaultHandle): CardApi => {
    let api = apis.get(v.address)
    if (!api) {
      api = createCardApi({
        baseUrl: deps.cardApiUrl,
        vault: v.address,
        sign: v.sign,
        fetch: deps.fetch,
        now: deps.now,
      })
      apis.set(v.address, api)
    }
    return api
  }
  /** An independent withdrawal that the wallet requested: the test stack has no read route for it. */
  const exits = new Map<string, { units: bigint; applyAt: bigint }>()
  const cents = (units: bigint) => centsOf(units, unitsPerCent).toString()
  const unsupported = (): never => {
    throw new CardTestModeError("unsupported")
  }

  return {
    unitsPerCent,
    chainNow: async () => BigInt(deps.now()),
    maxNoteUnits: async () => unitsOf(deps.maxNoteCents ?? 10n ** 12n, unitsPerCent),
    vaultAt: deps.vaultAt,

    /** A Vault exists in the test stack once it is registered, so the Card System's answer says. */
    async isDeployed(v) {
      try {
        await apiOf(v).me()
        return true
      } catch (err) {
        if (err instanceof CardApiError && err.status >= 400 && err.status < 500) return false
        throw err
      }
    },
    async registerLocally() {},
    async deploy() {},

    async readState(v): Promise<VaultChainState> {
      const { view } = await apiOf(v).me()
      const exit = exits.get(v.address)
      return {
        tokensUnits: unitsOf(BigInt(view.tokens), unitsPerCent),
        creditUnits: unitsOf(BigInt(view.credit), unitsPerCent),
        controller: v.account,
        pendingController: ZERO,
        controllerApplyAt: 0n,
        card: ZERO,
        perTxnUnits: program.perTxnCap,
        perDayUnits: program.perDayCap,
        pendingPerTxnUnits: 0n,
        pendingPerDayUnits: 0n,
        capsApplyAt: 0n,
        exitUnits: exit?.units ?? 0n,
        exitApplyAt: exit?.applyAt ?? 0n,
      }
    },

    async fund(v, units) {
      await post(`/dev/vault/${v.address}/deposit`, { cents: cents(units) })
    },
    async setCard(v, commitment) {
      await post(`/dev/vault/${v.address}/card`, { commitment })
    },
    async requestExit(v, units) {
      await post(`/dev/vault/${v.address}/exit`, { cents: cents(units) })
      exits.set(v.address, { units, applyAt: BigInt(deps.now()) + program.exitDelay })
    },
    async exit(v, amounts) {
      const total = amounts.reduce((a, b) => a + b, 0n)
      await post(`/dev/vault/${v.address}/withdraw`, { cents: cents(total) })
      exits.delete(v.address)
    },
    async withdraw(v, chunks) {
      const total = chunks.reduce((a, c) => a + c.amountUnits, 0n)
      await post(`/dev/vault/${v.address}/withdraw`, { cents: cents(total) })
    },

    requestCaps: unsupported,
    requestController: unsupported,
    cancelExit: unsupported,
    recover: unsupported,
  }
}
