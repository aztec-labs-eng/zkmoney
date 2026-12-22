import { mapRange } from "@obsidion/front-core"
import { stateMap } from "../../../front-core/test/engine/store/stateMap"
import type { WalletDb, WalletDbBackend, WalletOp } from "../../src/platform/storage/walletStorage"

type Stored = { state: Map<string, string>; held: boolean }

export type ApplyHook = (version: string, ops: readonly WalletOp[]) => void | Promise<void>

export class FakeWalletDbs implements WalletDbBackend {
  readonly stored = new Map<string, Stored>()
  onApply?: ApplyHook

  reset(): void {
    this.stored.clear()
    this.onApply = undefined
  }

  db(version: string): Stored {
    let entry = this.stored.get(version)
    if (!entry) {
      entry = { state: new Map(), held: false }
      this.stored.set(version, entry)
    }
    return entry
  }

  async open(version: string, persistent: boolean): Promise<WalletDb> {
    const entry: Stored = persistent ? this.db(version) : { state: new Map(), held: false }
    if (entry.held) {
      const busy = new Error(`pool .aztec-kv-wallet_${version} is busy`)
      busy.name = "SqlitePoolBusyError"
      throw busy
    }
    entry.held = true
    let closed = false
    return {
      persistent,
      load: async () => ({ state: new Map(entry.state) }),
      get: async (key) => entry.state.get(key),
      getMany: async (keys) => keys.map((key) => entry.state.get(key)),
      range: (prefix, opts) => mapRange(stateMap(entry.state), prefix, opts),
      apply: async (ops) => {
        if (closed) throw new Error(`wallet_${version} is closed`)
        await this.onApply?.(version, ops)
        for (const [key, value] of ops) {
          if (value === null) entry.state.delete(key)
          else entry.state.set(key, value)
        }
      },
      close: async () => {
        closed = true
        entry.held = false
      },
    }
  }

  async list(): Promise<string[]> {
    return [...this.stored.keys()]
  }
}

const SHARED = Symbol.for("zk.money/test-wallet-dbs")

export function testWalletDbs(): FakeWalletDbs {
  const holder = globalThis as { [SHARED]?: FakeWalletDbs }
  return (holder[SHARED] ??= new FakeWalletDbs())
}
