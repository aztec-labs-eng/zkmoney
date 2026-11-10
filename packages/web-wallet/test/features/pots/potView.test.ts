// @vitest-environment node
import { describe, expect, it } from "vitest"
import type { PotRecord } from "@obsidion/front-core"
import {
  endOfDay,
  inviteOf,
  JOIN_PATH,
  potInviteUrl,
  typedAmount,
} from "../../../src/features/pots/potView"

const hex = (byte: string) => `0x${byte.repeat(32)}`

const record: PotRecord = {
  address: hex("0a"),
  secret: hex("01"),
  classId: hex("02"),
  chainId: 11155111,
  rollupVersion: 7,
  name: "Ski trip",
  invite: hex("03"),
  invites: [hex("04")],
  addedAt: 1,
}

describe("pot view", () => {
  it("hands a friend an invite link that opens the same pot and that invite", () => {
    const url = potInviteUrl("https://wallet.example", record, hex("04"))
    expect(url.startsWith(`https://wallet.example${JOIN_PATH}#`)).toBe(true)
    const invite = inviteOf(new URL(url).hash)
    expect(invite).toBeDefined()
    expect(invite!.potSecret.toString()).toBe(record.secret)
    expect(invite!.classId.toString()).toBe(record.classId)
    expect(invite!.inviteSecret.toString()).toBe(hex("04"))
    expect(invite!.name).toBe(record.name)
    expect([invite!.chainId, invite!.rollupVersion]).toEqual([record.chainId, record.rollupVersion])
  })

  it("opens no pot from a fragment that is not an invite", () => {
    expect(inviteOf("#not-an-invite")).toBeUndefined()
  })

  it.each([
    ["12.5", 12_500_000_000_000_000_000n],
    ["0", undefined],
    ["1.234", undefined],
    ["1e3", undefined],
    ["", undefined],
  ])("reads %j as %s base units", (text, atomic) => {
    expect(typedAmount(text, 18)).toBe(atomic)
  })

  it("ends a picked day at its last second", () => {
    const end = endOfDay("2026-12-09")
    expect(end).toBeDefined()
    expect(new Date(Number(end) * 1000).getDate()).toBe(9)
    expect(new Date(Number(end! + 1n) * 1000).getDate()).toBe(10)
  })

  it.each(["", "20266-12-09"])("names no day for a date input that reads %j", (day) => {
    expect(endOfDay(day)).toBeUndefined()
  })
})
