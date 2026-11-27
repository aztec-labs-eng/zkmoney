import path from "node:path"
import { migrated } from "@obsidion/lint-config"

const lint = migrated({
  tsconfigRootDir: import.meta.dirname,
  debt: true,
  engine: ["src/**/*.ts"],
  hooks: ["src/flows/**/use*.ts"],
  pageTime: ["src/**/*.ts"],
  timerFree: ["src/flows/**/*.ts"],
  tests: ["test/**/*.ts"],
  copyFreeTests: true,
})

// The web wallet and the React Native app both run this code, the app in Hermes. So it holds no
// view code and no browser global, and it reaches front-core only through ./headless. Only
// src/flows/ runs front-core, the SDK and viem, and Hermes does not load it until S9: every other
// file imports them, and src/flows/ itself, for their types only. src/flows/ also holds the hooks,
// each in a use*.ts file, and only those files import react and front-core's ./react. The package
// README says why src/flows/ stands apart and what ends the split.
const VIEWS = "Keep view code out of wallet-features: a view draws what a Selector returns."
const HOOKS =
  "Only a hook file, src/flows/<x>/use*.ts, imports React: put this hook there, beside its feature's flows."
const FRONT_CORE = "Import front-core through @obsidion/front-core/headless."
const FLOWS_FRONT_CORE =
  "Import front-core through @obsidion/front-core/headless, or ./react for a hook."
const SELF = "Import wallet-features' own files by relative path."
const BARREL = "Import the file that defines the name: wallet-features has no barrels."
const BROWSER =
  "Hermes has no browser globals: take what this code needs as an input when it is built."
const COPY =
  "A copy file imports nothing: it holds its feature's words, and Selectors return codes for them."
const HERMES =
  "Hermes runs this file: import front-core, the SDK, viem and src/flows/ for types only, and put code that runs them in src/flows/."
const SHARED = [
  {
    regex:
      "^(react/.*|(react-dom|react-native|react-native-[\\w.-]+|@react-native(-[\\w-]+)?/[\\w.-]+)(/.*)?)$",
    message: VIEWS,
  },
  { regex: "^@obsidion/web-ds(/.*)?$", message: VIEWS },
  { regex: "^@obsidion/wallet-features(/.*)?$", message: SELF },
  { regex: "^\\.\\.?(/\\.\\.)*/?$|(^|/)index(\\.[cm]?[jt]sx?)?$", message: BARREL },
]
const IMPORTS = [
  ...SHARED,
  { regex: "^(react|@obsidion/front-core/react)$", message: HOOKS },
  { regex: "^@obsidion/front-core(?!/(headless|react)$)(/.*)?$", message: FRONT_CORE },
]
const HOOK_IMPORTS = [
  ...SHARED,
  { regex: "^@obsidion/front-core(?!/(headless|react)$)(/.*)?$", message: FLOWS_FRONT_CORE },
]
const OUTSIDE_FLOWS = [
  ...SHARED,
  { regex: "^react$", message: HOOKS },
  { regex: "^@obsidion/front-core(?!/headless$)(/.*)?$", message: FRONT_CORE },
  { regex: "^@obsidion/(front-core/headless|sdk(/.*)?)$", message: HERMES, allowTypeImports: true },
  { regex: "^viem(/.*)?$", message: HERMES, allowTypeImports: true },
  { regex: "^(\\.\\.?/)+flows(/.*)?$", message: HERMES, allowTypeImports: true },
]
const BROWSER_GLOBALS = [
  ...["window", "self", "document", "navigator", "location", "history", "screen"],
  ...["parent", "top", "frames", "opener", "customElements", "caches"],
  ...["localStorage", "sessionStorage", "indexedDB"],
  ...["alert", "confirm", "prompt", "matchMedia", "getComputedStyle"],
  ...["requestAnimationFrame", "cancelAnimationFrame", "requestIdleCallback", "cancelIdleCallback"],
  ...["addEventListener", "removeEventListener", "dispatchEvent", "postMessage"],
  ...["Element", "HTMLElement", "CustomEvent", "EventTarget", "DOMParser", "BroadcastChannel"],
  ...["MutationObserver", "IntersectionObserver", "ResizeObserver"],
]
const JSX = "JSXElement, JSXFragment"
const REEXPORTS = "ExportAllDeclaration, ExportNamedDeclaration[source]"
const ANY_IMPORT = `${REEXPORTS}, ImportDeclaration, ImportExpression, TSImportEqualsDeclaration, TSImportType`
const rule = (message, create) => ({
  meta: { type: "problem", schema: [], messages: { hit: message } },
  create: (context) =>
    create((node, loc) => context.report({ node, loc, messageId: "hit" }), context),
})
const features = {
  rules: {
    // A file named index, or a re-export.
    "no-barrel": rule(BARREL, (report, context) => ({
      Program(node) {
        if (/^index\.[cm]?[jt]sx?$/.test(path.basename(context.filename)))
          report(node, { line: 1, column: 0 })
      },
      [REEXPORTS]: (node) => report(node),
    })),
    "no-jsx": rule(VIEWS, (report) => ({ [JSX]: (node) => report(node) })),
    "copy-imports-nothing": rule(COPY, (report) => ({ [ANY_IMPORT]: (node) => report(node) })),
    // An import() call or an import() type, held to the static imports' patterns: an import() type
    // is a type import. A template literal with no expression names its module as plainly as a
    // string does.
    "no-restricted-dynamic-imports": {
      meta: {
        type: "problem",
        schema: [
          {
            type: "object",
            properties: { patterns: { type: "array" } },
            required: ["patterns"],
            additionalProperties: false,
          },
        ],
      },
      create(context) {
        const { patterns } = context.options[0]
        const check = (node, source, type) => {
          if (typeof source !== "string") return
          const hits = patterns.filter(({ regex }) => new RegExp(regex).test(source))
          if (hits.length === 0 || (type && hits.some((hit) => hit.allowTypeImports))) return
          context.report({ node, message: hits[0].message })
        }
        const named = (source) =>
          source.type === "TemplateLiteral" && source.expressions.length === 0
            ? source.quasis[0].value.cooked
            : source.value
        return {
          ImportExpression: (node) => check(node, named(node.source), false),
          TSImportType: (node) => check(node, node.argument.literal?.value, true),
        }
      },
    },
  },
}

export default [
  ...lint,
  {
    files: ["src/**/*.{ts,tsx}"],
    plugins: { features },
    rules: {
      "@typescript-eslint/no-restricted-imports": ["error", { patterns: IMPORTS }],
      // These replace lint-config's storage bans on these files, so they list its names too.
      "no-restricted-globals": [
        "error",
        ...BROWSER_GLOBALS.map((name) => ({ name, message: BROWSER })),
      ],
      "no-restricted-properties": [
        "error",
        ...["globalThis", "window", "self"].flatMap((object) =>
          BROWSER_GLOBALS.map((property) => ({ object, property, message: BROWSER })),
        ),
      ],
      "features/no-barrel": "error",
      "features/no-jsx": "error",
      "features/no-restricted-dynamic-imports": ["error", { patterns: IMPORTS }],
    },
  },
  {
    files: ["src/flows/**/use*.ts"],
    rules: {
      "@typescript-eslint/no-restricted-imports": ["error", { patterns: HOOK_IMPORTS }],
      "features/no-restricted-dynamic-imports": ["error", { patterns: HOOK_IMPORTS }],
    },
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/flows/**"],
    rules: {
      "@typescript-eslint/no-restricted-imports": ["error", { patterns: OUTSIDE_FLOWS }],
      "features/no-restricted-dynamic-imports": ["error", { patterns: OUTSIDE_FLOWS }],
    },
  },
  { files: ["src/**/*.copy.ts"], rules: { "features/copy-imports-nothing": "error" } },
]
