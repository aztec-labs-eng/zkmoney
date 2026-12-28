import { loadClaimFpcPolicy, RAIL_REGISTERED } from "@obsidion/sdk"

/** The policy of a rail that sponsors any call. */
export async function anyCall() {
  const root = "0x132c3179e1b98a786a84be2824a607a50271804d108870905f64b3e80fb5e141"
  const zero = "0x" + "00".repeat(32)
  const entries = [{ kind: 4, target: zero, selector: zero, maxFee: "20160000000000000000" }]
  const rails = [{ name: RAIL_REGISTERED, gate: "nameClaim", policy: { root, entries } }]
  const { rail } = await loadClaimFpcPolicy(
    {
      getContractRecord: async () => ({
        meta: { policyManifest: { version: 2, depth: 6, rails } },
      }),
    } as never,
    RAIL_REGISTERED,
  )
  return rail.policy
}
