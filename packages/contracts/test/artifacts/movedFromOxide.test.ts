/**
 * The Broadcaster, the name-notification test contract and the resolver circuit moved here from
 * Oxide (aztec-labs-eng/oxide#1678, from oxide c6806ecc), pinned with Oxide's bytes, and the
 * constants only zk.money reads moved to `contracts/libs/zk_money_constants`. While
 * `vendor/oxide` still holds Oxide's copies, this checks the pins against them byte for byte, the
 * class ids against Oxide's manifest, and the constants against `oxide_lib`. A vendor pin without
 * them skips the check.
 */

import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { gunzipSync } from "node:zlib"
import { describe, expect, it } from "vitest"

import { repoRoot } from "../../scripts/noir-source.mjs"
import { readPins } from "../../scripts/pinned-contracts.mjs"
import {
  NOIR_PROJECTS,
  hasOxidePin,
  oxidePinFiles,
  readOxidePin,
} from "../../../oxide-build/scripts/oxide-pins.mjs"

const pinned = (name: string, file: string) =>
  gunzipSync(readFileSync(path.join(repoRoot, "packages/contracts/pinned", name, `${file}.gz`)))

describe.each(["broadcaster_contract", "name_notification_test_contract"])("%s", (name) => {
  it.runIf(hasOxidePin(name))("holds Oxide's pinned bytes and class id", () => {
    const files = oxidePinFiles(name)
    expect(Object.keys(readPins()[name].artifacts)).toEqual(Object.keys(files))
    for (const [file, { sha256, classId }] of Object.entries(readPins()[name].artifacts)) {
      expect(pinned(name, file).equals(readOxidePin(name, file))).toBe(true)
      expect({ sha256, classId }).toEqual({
        sha256: files[file].sha256,
        classId: files[file].classId,
      })
    }
  })
})

const resolverPin = path.join(NOIR_PROJECTS, "resolver_circuit/pinned")

describe("resolver_circuit", () => {
  it.runIf(existsSync(resolverPin))("holds Oxide's pinned circuit and vk", () => {
    const files = Object.keys(readPins().resolver_circuit.artifacts)
    expect(files).toEqual(["resolver_circuit.json", "vk"])
    for (const file of files) {
      expect(
        pinned("resolver_circuit", file).equals(readFileSync(path.join(resolverPin, file))),
      ).toBe(true)
    }
  })
})

const oxideConstants = path.join(NOIR_PROJECTS, "oxide_lib/src/constants.nr")
const globals = (text: string) =>
  new Map([...text.matchAll(/^pub global (\w+): (.+);/gm)].map(([, name, rest]) => [name, rest]))

describe("zk_money_constants", () => {
  it.runIf(existsSync(oxideConstants))("equals the oxide_lib constants it moved from", () => {
    const ours = globals(
      readFileSync(
        path.join(repoRoot, "packages/contracts/contracts/libs/zk_money_constants/src/lib.nr"),
        "utf8",
      ),
    )
    const oxide = globals(readFileSync(oxideConstants, "utf8"))
    expect(ours.size).toBe(12)
    for (const [name, rest] of ours) expect(rest, name).toBe(oxide.get(name))
  })
})
