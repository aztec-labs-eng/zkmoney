// Slow and disabled test patterns. ratchet.mjs fails a change that adds one. The ones that predate
// it stay until someone removes them.
import tseslint from "typescript-eslint"

import { IGNORES, TEST_FILES } from "./files.mjs"

const SUITE = /^(it|test|describe|suite)$/
const SKIP = /^(skip|only|fixme|skipIf|runIf)$/
const EMPTY_TX = /^sendEmptyTxs?$/
const RUN_EVERY_TEST = "Run every test. Skipped and focused tests hide failures."

export default [
  { ignores: IGNORES },
  {
    files: TEST_FILES,
    languageOptions: { parser: tseslint.parser },
    // An inline disable would bypass the ratchet.
    linterOptions: { noInlineConfig: true, reportUnusedDisableDirectives: "off" },
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          // Vitest and Playwright alike, at any depth: `test.describe.serial.only`.
          selector: `MemberExpression[property.name=${SKIP}]:has(Identifier[name=${SUITE}])`,
          message: RUN_EVERY_TEST,
        },
        {
          selector:
            `CallExpression:matches([callee.name=${SUITE}], [callee.object.name=${SUITE}]) > ObjectExpression > ` +
            "Property[key.name=/^(skip|only)$/]:not([value.value=false])",
          message: RUN_EVERY_TEST,
        },
        {
          selector: "CallExpression[callee.property.name='waitForTimeout']",
          message: "Wait for a condition instead.",
        },
        {
          selector:
            `CallExpression:matches([callee.name=${EMPTY_TX}], [callee.property.name=${EMPTY_TX}])` +
            ":not(FunctionDeclaration[id.name='advanceChain'] *)",
          message: "Produce a block with advanceChain (packages/sdk/test/utils/helper.ts).",
        },
      ],
    },
  },
]
