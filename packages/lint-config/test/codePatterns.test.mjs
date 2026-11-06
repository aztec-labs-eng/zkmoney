import assert from "node:assert/strict"
import { test } from "node:test"
import { ESLint } from "eslint"
import { migrated } from "../index.mjs"

const eslint = new ESLint({
  cwd: import.meta.dirname,
  overrideConfigFile: true,
  overrideConfig: migrated({
    tsconfigRootDir: import.meta.dirname,
    debt: true,
    react: ["src/never.ts"],
  }),
})
const rulesAt = async (code, file = "src/probe.ts") => {
  const [result] = await eslint.lintText(code, { filePath: `${import.meta.dirname}/${file}` })
  return result.messages.map((m) => m.ruleId)
}

for (const [rule, rejected, allowed] of [
  [
    "local/float-amount",
    [
      "Number(formatUnits(amount, decimals))",
      "parseFloat(formatUnits(amount, 18))",
      "parseUnits(String(amount), decimals)",
      "parseUnits(amount.toString(), decimals)",
      "parseUnits(amount.toFixed(2), decimals)",
      "BigInt(Math.round(amount * 10 ** decimals))",
      "BigInt(Math.floor(a.b * 10 ** 18))",
    ],
    [
      "formatUnits(amount, decimals)",
      'parseUnits("1.5", decimals)',
      "parseUnits(input, decimals)",
      "Number(count)",
      "BigInt(Math.floor(ms / 1000))",
      "10n ** BigInt(Math.max(a - b, 0))",
    ],
  ],
  [
    "local/page-exit",
    [
      "location.reload()",
      "window.location.reload()",
      'location.assign("/")',
      'window.location.replace("/")',
      'location.href = "/"',
    ],
    ["reloadPage()", 'leavePage("/")', "location.pathname", 'history.replace("/")', "const a = location.href"],
  ],
  [
    "local/hex-compare",
    [
      "const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()",
      "const same = (a: string, b: string): boolean => { return a.toLowerCase() === b.toLowerCase() }",
      "function same(x: string, y: string) { return x.toLowerCase() === y.toLowerCase() }",
    ],
    [
      "const f = (a: string, b: string) => a.toLowerCase() === c.toLowerCase()",
      "const f = (a: string, b: string) => a.toLowerCase() !== b.toLowerCase()",
      "const f = async (a: string, b: string) => a.toLowerCase() === b.toLowerCase()",
      "const f = (a: string, b: string) => { log(a); return a.toLowerCase() === b.toLowerCase() }",
      "list.find((c) => c.address.toLowerCase() === target.toLowerCase())",
    ],
  ],
])
  test(`${rule} rejects its pattern and allows lookalikes`, async () => {
    for (const code of rejected) assert.ok((await rulesAt(code)).includes(rule), code)
    for (const code of allowed) assert.ok(!(await rulesAt(code)).includes(rule), code)
  })

test("a rule's home may hold the code that the rule rejects elsewhere", async () => {
  const exit = "location.reload()"
  assert.ok((await rulesAt(exit)).includes("local/page-exit"))
  assert.ok(!(await rulesAt(exit, "src/platform/storage/walletStorage.ts")).includes("local/page-exit"))
})
