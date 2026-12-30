import assert from "node:assert/strict"
import { test } from "node:test"
import {
  recordedPasskey,
  routeNote,
  signInRoute,
  type RouteNote,
  type SignInRoute,
} from "../../../src/logic/passkey/passkey.ts"

const ANSWER = {
  credentialId: "id",
  authenticatorData: "00",
  clientDataJSON: "7b7d",
  signature: "30",
  prfFirst: "aa",
}

test("a recorded answer is read as the passkey gave it", () => {
  assert.deepEqual(recordedPasskey(JSON.stringify(ANSWER)), ANSWER)
  const unnamed = { ...ANSWER, userHandle: null }
  assert.deepEqual(recordedPasskey(JSON.stringify(unnamed)), unnamed)
})

const notAnswers: [what: string, json: string | undefined][] = [
  ["no setting", undefined],
  ["text that is not JSON", "{"],
  ["JSON that is not an object", "null"],
  ["an answer with no signature", JSON.stringify({ ...ANSWER, signature: undefined })],
  ["an answer whose credential id is not text", JSON.stringify({ ...ANSWER, credentialId: 7 })],
  ["an answer whose PRF output is not text", JSON.stringify({ ...ANSWER, prfFirst: [170] })],
]

for (const [what, json] of notAnswers) {
  test(`${what} gives no test passkey`, () => {
    assert.equal(recordedPasskey(json), undefined)
  })
}

const PROMPT: SignInRoute = { kind: "prompt" }
const RECORDED: SignInRoute = { kind: "recorded", answer: ANSWER }

const routes: [
  what: string,
  domain: string | undefined,
  network: string | undefined,
  recorded: boolean,
  route: SignInRoute | undefined,
][] = [
  [
    "with no recorded answer, a domain that can name the app asks iOS",
    "dev.zk.money",
    "testnet",
    false,
    PROMPT,
  ],
  ["the prompt wins over a recorded answer", "dev.zk.money", "sandbox", true, PROMPT],
  ["localhost falls back to the recorded answer", "localhost", "sandbox", true, RECORDED],
  ["a page that names no domain does too", undefined, "sandbox", true, RECORDED],
  ["a mainnet build asks iOS", "auth.zk.money", "mainnet", false, PROMPT],
  ["a mainnet build asks iOS over a recorded answer", "auth.zk.money", "mainnet", true, PROMPT],
  ["a recorded answer never opens mainnet", "localhost", "mainnet", true, undefined],
  ["nor on a mainnet page that names no domain", undefined, "mainnet", true, undefined],
  ["with neither, the build cannot sign in", "localhost", "sandbox", false, undefined],
  [
    "nothing signs in before the page names its network",
    "dev.zk.money",
    undefined,
    true,
    undefined,
  ],
]

for (const [what, domain, network, recorded, route] of routes) {
  test(what, () => {
    assert.deepEqual(signInRoute(domain, network, recorded ? ANSWER : undefined), route)
  })
}

const software: [
  what: string,
  domain: string | undefined,
  network: string | undefined,
  recorded: boolean,
  route: SignInRoute | undefined,
][] = [
  [
    "a simulator's software passkeys answer a sandbox page's prompt",
    "localhost",
    "sandbox",
    false,
    PROMPT,
  ],
  ["a recorded answer the tester set wins over them", "localhost", "sandbox", true, RECORDED],
  ["they never open mainnet", "localhost", "mainnet", false, undefined],
  ["nor any network but the sandbox", "localhost", "testnet", false, undefined],
  ["nor a page that names no domain", undefined, "sandbox", false, undefined],
  ["nor a page that has not named its network", "localhost", undefined, false, undefined],
]

for (const [what, domain, network, recorded, route] of software) {
  test(what, () => {
    assert.deepEqual(signInRoute(domain, network, recorded ? ANSWER : undefined, true), route)
  })
}

const notes: [
  what: string,
  network: string | undefined,
  route: SignInRoute | undefined,
  note: RouteNote | undefined,
][] = [
  [
    "the way in says nothing on how it signs in before the page names its network",
    undefined,
    undefined,
    undefined,
  ],
  [
    "a build that cannot sign in says so once the page names its network",
    "mainnet",
    undefined,
    "unavailable",
  ],
  ["a development build names its test passkey", "sandbox", RECORDED, "testPasskey"],
  ["a build that asks for a passkey needs no line", "mainnet", PROMPT, undefined],
]

for (const [what, network, route, note] of notes) {
  test(what, () => {
    assert.equal(routeNote(network, route), note)
  })
}
