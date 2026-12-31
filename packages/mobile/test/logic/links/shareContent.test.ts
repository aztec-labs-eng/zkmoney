import assert from "node:assert/strict"
import { test } from "node:test"
import { shareContent } from "../../../src/logic/links/shareContent.ts"

const link = "https://zk.money/p#x"

test("a shared link reaches Android's share sheet inside the message, since it drops a url", () => {
  assert.deepEqual(shareContent("I sent you $20.00", link, "android"), {
    message: `I sent you $20.00\n${link}`,
  })
})

test("iOS's share sheet takes the link apart from the message, so an app can preview it", () => {
  assert.deepEqual(shareContent("I sent you $20.00", link, "ios"), {
    message: "I sent you $20.00",
    url: link,
  })
})
