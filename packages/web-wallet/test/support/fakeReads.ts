import { ON_DEMAND, resource, type Resource } from "@obsidion/front-core"
import type { PageChain } from "../../src/session/pageChain"

type Field = {
  [K in keyof PageChain]: PageChain[K] extends Resource<unknown> ? K : never
}[keyof PageChain]
const FIELDS: Record<Field, true> = {
  oxideTuple: true,
  oxideDeployment: true,
  feeTokenBridgeTuple: true,
  deploymentTable: true,
  manifestBridges: true,
  retiredRollupSources: true,
  otherManifestSources: true,
  manifestDeployments: true,
  oxideEnv: true,
  currentTxAmountCap: true,
  skySavings: true,
  savingsTuple: true,
  withdrawalRails: true,
  activeWithdrawalExecutor: true,
}

/** Members that are no read: a fake for one stands as given. */
const PLAIN = new Set(["invalidateDeployment", "broadcasterArtifact", "ensClient", "ensName"])

/** Page reads over fakes of their reads: each demand calls its fake again, an undefined answer as null. */
export const fakeReads = (fakes: Record<string, (...args: never[]) => unknown>) =>
  Object.fromEntries(
    Object.entries(fakes).map(([name, fake]) => {
      const read = (...args: never[]) =>
        resource(name, { ...ON_DEMAND, keep: 0 }, async () => (await fake(...args)) ?? null)
      const field = () => {
        const r = read()
        return { ...r, refresh: r.retry }
      }
      return [name, PLAIN.has(name) ? fake : name in FIELDS ? field() : read]
    }),
  ) as unknown as PageChain

/** Puts {@link fakeReads} over `fakes` in place of `reads`' own. */
export const assignReads = (reads: PageChain, fakes: Parameters<typeof fakeReads>[0]) =>
  Object.assign(reads, fakeReads(fakes))
