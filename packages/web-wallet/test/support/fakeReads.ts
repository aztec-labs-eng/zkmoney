import { ON_START, resource, service, type Resource } from "@obsidion/front-core"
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
}

/** Members that are no read: a fake for one stands as given. */
const PLAIN = new Set([
  "invalidateDeployment",
  "broadcasterArtifact",
  "ensClient",
  "ensName",
  "teeSignerOfToken",
])

/** Members that are services: each ask builds one over its fake. */
const SERVICES = new Set(["withdrawalRails", "swapSimulator", "connectFleetSigner"])

/** Page reads over fakes of their reads: each start calls its fake again, an undefined answer as null. */
export const fakeReads = (fakes: Record<string, (...args: never[]) => unknown>) =>
  Object.fromEntries(
    Object.entries(fakes).map(([name, fake]) => {
      const read = (...args: never[]) =>
        resource(name, { ...ON_START, keep: 0 }, async () => (await fake(...args)) ?? null)
      const field = () => {
        const r = read()
        return { ...r, refresh: r.retry }
      }
      const asked = (...args: never[]) =>
        service(name, { from: [], retry: "manual" }, async () => fake(...args))
      const member = PLAIN.has(name)
        ? fake
        : SERVICES.has(name)
        ? asked
        : name in FIELDS
        ? field()
        : read
      return [name, member]
    }),
  ) as unknown as PageChain

/** Puts {@link fakeReads} over `fakes` in place of `reads`' own. */
export const assignReads = (reads: PageChain, fakes: Parameters<typeof fakeReads>[0]) =>
  Object.assign(reads, fakeReads(fakes))
