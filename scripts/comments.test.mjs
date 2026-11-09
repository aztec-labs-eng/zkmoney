import assert from "node:assert/strict"
import { test } from "node:test"
import { commentsByLine } from "./comments.mjs"

const lines = (text, file = "a.ts") => Object.fromEntries(commentsByLine(text, file))

test("a directive quoted in a string or template is no comment", () => {
  const text = [
    'export const a = "/* eslint-disable -- ZKM-1778 */"',
    "export const b = `",
    "/* eslint-disable */",
    "// eslint-disable -- ZKM-1778 ${a}",
    "`",
    "export const c = /\\/* eslint-disable *\\//",
  ].join("\n")
  assert.deepEqual(lines(text), {})
})

test("each real comment counts on the line it starts", () => {
  const text = [
    "/* eslint-disable */",
    'export const a = "x" // eslint-disable-line no-console -- ZKM-1',
    "/** doc */",
    "export const b = `${/* inside */ a}`",
  ].join("\n")
  assert.deepEqual(lines(text), {
    1: ["/* eslint-disable */"],
    2: ["// eslint-disable-line no-console -- ZKM-1"],
    3: ["/** doc */"],
    4: ["/* inside */"],
  })
})

test("JSX text is no comment; a comment in a JSX expression is", () => {
  const text = [
    "export const A = () => (",
    "  <p>",
    "    // eslint-disable",
    "    {/* eslint-disable */}",
    "    <b>// eslint-disable</b>{a}// eslint-disable",
    "  </p>",
    ") // eslint-disable-line no-console -- ZKM-1",
  ].join("\n")
  assert.deepEqual(lines(text, "a.tsx"), {
    4: ["/* eslint-disable */"],
    7: ["// eslint-disable-line no-console -- ZKM-1"],
  })
})
