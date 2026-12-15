import assert from "node:assert/strict"
import { test } from "node:test"
import { pageInsets } from "./pageInsets.ts"

const screen = { top: 44, right: 0, bottom: 34, left: 0 }
const railScreen = { ...screen, right: 68 }
const tab = { top: 44, right: 0, bottom: 83, left: 0 }
const none = { top: 0, right: 0, bottom: 0, left: 0 }

const cases = [
  {
    name: "a shown bar keeps its tab's insets, whose bottom counts the bar",
    screen,
    tab,
    hidden: false,
    want: tab,
  },
  {
    name: "a reused tab provider that reports no insets keeps the screen's",
    screen,
    tab: none,
    hidden: false,
    want: screen,
  },
  {
    name: "a rail on the right, as on iPhone Duo, stays when the tab reports none",
    screen: railScreen,
    tab: none,
    hidden: false,
    want: railScreen,
  },
  {
    name: "a hidden bar takes the screen's insets, though its tab keeps the bar's height",
    screen,
    tab,
    hidden: true,
    want: screen,
  },
]

for (const { name, screen, tab, hidden, want } of cases) {
  test(name, () => {
    assert.deepEqual(pageInsets(screen, tab, hidden), want)
  })
}
