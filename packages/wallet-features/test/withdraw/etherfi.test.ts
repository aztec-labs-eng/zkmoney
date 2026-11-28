/**
 * The ether.fi verdict the withdraw flow shows for the address in the field, from the lookup that
 * reads it.
 */
import { describe, expect, it } from "vitest"
import { getAddress } from "viem"
import type { EtherfiAddressVerdict, Lookup } from "@obsidion/front-core/headless"
import { selectEtherfiAddressVerdict } from "../../src/withdraw/etherfi"

const TARGET = getAddress(`0x${"dd".repeat(20)}`)

describe("selectEtherfiAddressVerdict", () => {
  it.each<[string, EtherfiAddressVerdict["kind"], Lookup<EtherfiAddressVerdict>]>([
    ["the debounce", "checking", { status: "idle" }],
    ["the read", "checking", { status: "waiting", late: false }],
    ["a read past the wait", "unknown", { status: "waiting", late: true }],
    ["a failed lookup", "checking", { status: "failed", error: new Error("rpc down") }],
    ["a confirmed answer", "confirmed", { status: "answered", value: { kind: "confirmed" } }],
    ["an Optimism safe", "account", { status: "answered", value: { kind: "account" } }],
    ["a rejected answer", "rejected", { status: "answered", value: { kind: "rejected" } }],
    [
      "an answer that could not tell",
      "unknown",
      { status: "answered", value: { kind: "unknown" } },
    ],
  ])("%s -> %s", (_, kind, lookup) => {
    expect(selectEtherfiAddressVerdict(TARGET, lookup).kind).toBe(kind)
  })

  it("is idle without an address, whatever the lookup holds", () => {
    const answered: Lookup<EtherfiAddressVerdict> = {
      status: "answered",
      value: { kind: "confirmed" },
    }
    expect(selectEtherfiAddressVerdict(null, answered)).toEqual({ kind: "idle" })
  })
})
