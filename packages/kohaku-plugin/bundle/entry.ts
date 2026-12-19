import { createZkMoneyBroadcaster, createZkMoneyPlugin, windowPasskeyPrompt } from "../src"

Object.assign(globalThis, {
  zkMoney: { createZkMoneyPlugin, createZkMoneyBroadcaster, windowPasskeyPrompt },
})
