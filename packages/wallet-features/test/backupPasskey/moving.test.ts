// @vitest-environment node
import { describe, expect, it } from "vitest"
import {
  savingsTotal,
  type SavingsLine,
  type SavingsLineFigures,
} from "@obsidion/front-core/headless"
import { selectMoving } from "../../src/backupPasskey/moving"

const DAI = 10n ** 18n
/** Savings over lines of `[shares, value]`, a null value an unpriced line. */
const savings = (...lines: [bigint, bigint | null][]): SavingsLine => ({
  lines: lines.map(
    ([shares, value]) =>
      ({
        shares,
        position: value === null ? null : { shares, value, assetDecimals: 18 },
      } as unknown as SavingsLineFigures),
  ),
  hydrated: true,
  sharesReadAt: new Map(),
})

describe("what B8's move takes", () => {
  it.each([
    {
      name: "what Main Account keeps after paying, with no Savings line",
      balance: 5n * DAI,
      line: savings(),
      funding: 2n * DAI,
      refunds: 0,
      want: { total: 3n * DAI, parts: [{ kind: "main", atomic: 3n * DAI }] },
    },
    {
      name: "nothing of Main Account when the pay takes all of it",
      balance: DAI,
      line: savings(),
      funding: 2n * DAI,
      refunds: 0,
      want: { total: 0n, parts: [{ kind: "main", atomic: 0n }] },
    },
    {
      name: "no total before Main Account is read",
      balance: undefined,
      line: savings(),
      funding: 2n * DAI,
      refunds: 0,
      want: { total: undefined, parts: [{ kind: "main", atomic: undefined }] },
    },
    {
      name: "Savings beside Main Account, and the paylinks taken back",
      balance: 5n * DAI,
      line: savings([4n * DAI, 4n * DAI], [0n, 0n]),
      funding: 2n * DAI,
      refunds: 2,
      want: {
        total: 7n * DAI,
        parts: [
          { kind: "main", atomic: 3n * DAI },
          { kind: "savings", atomic: 4n * DAI },
          { kind: "links", count: 2 },
        ],
      },
    },
    {
      name: "no total and no Savings part while a line with shares is unpriced",
      balance: 5n * DAI,
      line: savings([4n * DAI, 4n * DAI], [DAI, null]),
      funding: 2n * DAI,
      refunds: 0,
      want: { total: undefined, parts: [{ kind: "main", atomic: 3n * DAI }] },
    },
  ])("$name", ({ balance, line, funding, refunds, want }) => {
    const savings = { lines: line.lines.length, total: savingsTotal(line) }
    expect(selectMoving(balance, savings, funding, refunds)).toEqual(want)
  })
})
