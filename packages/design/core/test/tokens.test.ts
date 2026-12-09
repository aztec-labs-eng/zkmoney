import assert from "node:assert/strict"
import { test } from "node:test"
import {
  drawnOn,
  px,
  references,
  textStyles,
  themeValues,
  themes,
  tokenGroups,
  tokens,
  type TextStyle,
  type Token,
} from "../src/tokens.ts"

test("no two groups name the same token", () => {
  const names = tokenGroups.flatMap((group) => Object.keys(group.tokens))
  assert.deepEqual(
    names.filter((name, i) => names.indexOf(name) !== i),
    [],
  )
  assert.equal(Object.keys(tokens).length, names.length)
})

test("every reference names a token, in every theme", () => {
  for (const [name, token] of Object.entries(tokens)) {
    for (const value of [token.value, "light" in token ? token.light : undefined]) {
      if (value === undefined) continue
      assert.doesNotMatch(value, /var\(/, `${name} writes CSS var() where it means {name}`)
      for (const ref of references(value))
        assert.ok(ref in tokens, `${name} refers to ${ref}, which is no token`)
    }
  }
  for (const theme of themes) {
    for (const [name, value] of Object.entries(themeValues(theme))) {
      assert.doesNotMatch(value, /[{}]/, `${name} keeps a reference in the ${theme} theme`)
    }
  }
})

test("radii and spacing are lengths in px", () => {
  for (const [name, token] of Object.entries(tokens)) {
    if (/^(radius|space)-/.test(name)) assert.equal(typeof px(token.value), "number")
  }
})

test("a text style sets one line height at most, and the web's set a ratio", () => {
  for (const [name, style] of Object.entries<TextStyle>(textStyles)) {
    assert.ok(style.lineHeight === undefined || style.leading === undefined, name)
    if (drawnOn(style, "web")) assert.ok(style.lineHeight !== undefined, name)
  }
})

test("the app's colors each take a light value, apart from those the light artboards keep", () => {
  const kept = [
    "border-active",
    "gradient-action",
    "surface-scrim",
    "shadow-float",
    "tone-pending-badge",
    "tone-failed-badge",
  ]
  const redesign = tokenGroups.find((group) => group.title.startsWith("The redesign"))
  assert.ok(redesign)
  const missing = Object.entries<Token>(redesign.tokens)
    .filter(([name, token]) => token.light === undefined && !kept.includes(name))
    .map(([name]) => name)
  assert.deepEqual(missing, [])
})
