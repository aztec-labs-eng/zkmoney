// @vitest-environment node
/**
 * Every call site of a sink that sends through the node must reach an admitted entry point through
 * the source: a sink inside an entry's callback, or inside a function every caller of which is
 * admitted the same way. A callee, or a function handed over rather than called, is resolved with
 * the TypeScript checker to the declaration it names (a function, a method, or a variable, field or
 * property holding one) through imports, barrels, namespaces and typed receivers alike. A member on
 * a receiver the checker cannot type is every function-valued member of that name when called, and
 * nothing when handed over: a same-named data field is no path into it. Packages outside the wallet,
 * dynamic imports, computed member access (`g["send"]`) and interface members taken by destructuring
 * are not followed. A guard on the list of admitted paths, not the guarantee; the node client is
 * that.
 */
import { readFileSync, readdirSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { join, relative } from "node:path"
import ts from "typescript"
import { describe, expect, it } from "vitest"

const SINKS = new Set([
  "sendTx",
  "proveTx",
  "prove",
  "createSponsoredPaylink",
  "claimSponsoredPaylink",
  "claimSponsoredPaylinkToL1",
  "refundSponsoredPaylink",
  "sendTokenSponsored",
  "exitToL1PrivateSponsored",
  "broadcastSipa",
  "maybeRefuel",
])

/**
 * The admitted paths: the three web entry points, and the registration broadcaster only
 * front-core's admitted signing steps drive. The value is the argument an entry admits, its
 * callback; an entry's own body is admitted as well.
 */
const ENTRIES = new Map<string, number | undefined>([
  ["runOperation", 1],
  ["trackBackgroundProve", 0],
  ["maybeRefuelFpc", undefined],
  ["createWebRegistrationBroadcaster", undefined],
])

/** The guard itself forwards `sendTx`: the hard stop, not a caller. */
const GUARD_FILE = "platform/guardedNode.ts"

const MODULE = "<module>"

/** A function-like declaration, keyed by file and position so same-named functions stay apart. */
interface Target {
  file: string
  node: ts.Node
}

interface CallSite {
  file: string
  line: number
  callee: string
  /** The nearest named function the call sits in; the module at the top level. */
  enclosing: string
  enclosingName: string
  /** The call sits inside an entry's admitted callback. */
  insideEntry: boolean
}

const keyOf = (file: string, node: ts.Node | undefined) => (node ? `${file}#${node.pos}` : MODULE)

const unwrap = (expr: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr) || ts.isNonNullExpression(expr)
    ? unwrap(expr.expression)
    : expr

const lastName = (expr: ts.Expression): string | undefined => {
  const inner = unwrap(expr)
  if (ts.isIdentifier(inner)) return inner.text
  if (ts.isPropertyAccessExpression(inner)) return inner.name.text
  if (ts.isCallExpression(inner)) return lastName(inner.expression)
  return undefined
}

const isFunctionLike = (node: ts.Node): node is ts.SignatureDeclaration & ts.Node =>
  ts.isFunctionDeclaration(node) ||
  ts.isMethodDeclaration(node) ||
  ts.isArrowFunction(node) ||
  ts.isFunctionExpression(node) ||
  ts.isGetAccessorDeclaration(node) ||
  ts.isConstructorDeclaration(node)

/** The name a function-like node is reached by, and whether it is a member (reached through a receiver). */
function functionName(node: ts.Node): { name: string; member: boolean } | undefined {
  if ((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) && node.name)
    return { name: node.name.getText(), member: ts.isMethodDeclaration(node) }
  if (ts.isGetAccessorDeclaration(node)) return { name: node.name.getText(), member: true }
  if (ts.isConstructorDeclaration(node)) return { name: "constructor", member: true }
  const parent = node.parent
  if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name))
    return { name: parent.name.text, member: false }
  if (ts.isPropertyAssignment(parent)) return { name: parent.name.getText(), member: true }
  if (ts.isPropertyDeclaration(parent)) return { name: parent.name.getText(), member: true }
  return undefined
}

/** The nearest named function-like ancestor; none at the top level. */
function enclosingFunction(node: ts.Node): ts.Node | undefined {
  for (let cursor = node.parent; cursor; cursor = cursor.parent) {
    if (isFunctionLike(cursor) && functionName(cursor)) return cursor
  }
  return undefined
}

const isFunctionValue = (node: ts.Node) =>
  ts.isArrowFunction(node) ||
  ts.isFunctionExpression(node) ||
  ts.isIdentifier(node) ||
  ts.isPropertyAccessExpression(node)

/** The node is, or sits inside, a function value passed to an entry as its admitted callback. */
function insideEntryCall(node: ts.Node): boolean {
  for (let cursor = node; cursor.parent; cursor = cursor.parent) {
    const parent = cursor.parent
    if (!ts.isCallExpression(parent)) continue
    const name = lastName(parent.expression)
    const index = name === undefined ? undefined : ENTRIES.get(name)
    if (index !== undefined && parent.arguments[index] === cursor && isFunctionValue(cursor)) {
      return true
    }
  }
  return false
}

/** A function handed over rather than called: a handler, a callback to another call, an alias. */
function escapingReference(node: ts.Node): ts.Expression | undefined {
  if (ts.isJsxExpression(node)) return node.expression
  if (!ts.isIdentifier(node) && !ts.isPropertyAccessExpression(node)) return undefined
  // The reference may sit under a cast or parentheses: judge the outermost wrapper's position.
  let top: ts.Node = node
  while (
    top.parent !== undefined &&
    (ts.isParenthesizedExpression(top.parent) ||
      ts.isAsExpression(top.parent) ||
      ts.isNonNullExpression(top.parent))
  ) {
    top = top.parent
  }
  const parent = top.parent
  if (parent === undefined) return undefined
  if (ts.isCallExpression(parent) && parent.arguments.includes(top as ts.Expression)) return node
  if (ts.isVariableDeclaration(parent) && parent.initializer === top) return node
  if (ts.isPropertyAssignment(parent) && parent.initializer === top) return node
  if (ts.isPropertyDeclaration(parent) && parent.initializer === top) return node
  if (ts.isShorthandPropertyAssignment(parent)) return node
  if (
    ts.isBinaryExpression(parent) &&
    parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    parent.right === top
  )
    return node
  if (ts.isReturnStatement(parent)) return node
  if (ts.isArrowFunction(parent) && parent.body === top) return node
  if (ts.isArrayLiteralExpression(parent)) return node
  return undefined
}

/** The function a declaration holds: the function itself, or the one a variable, field or property is initialized with. */
function functionValueOf(declaration: ts.Declaration): ts.Node | undefined {
  if (isFunctionLike(declaration)) return declaration
  if (
    ts.isVariableDeclaration(declaration) ||
    ts.isPropertyAssignment(declaration) ||
    ts.isPropertyDeclaration(declaration)
  ) {
    const value = declaration.initializer && unwrap(declaration.initializer)
    return value && isFunctionLike(value) ? value : undefined
  }
  return undefined
}

/** A program over the scanned files alone: relative imports resolve among them, packages stay unresolved. */
function programOver(files: Map<string, string>) {
  const sources = new Map<string, ts.SourceFile>()
  const key = (name: string) => name.replace(/^(\.\/|\/)/, "")
  const host: ts.CompilerHost = {
    getSourceFile: (name) => {
      const file = key(name)
      const text = files.get(file)
      if (text === undefined) return undefined
      let source = sources.get(file)
      if (!source) {
        source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
        sources.set(file, source)
      }
      return source
    },
    fileExists: (name) => files.has(key(name)),
    readFile: (name) => files.get(key(name)),
    directoryExists: () => true,
    getDirectories: () => [],
    getCurrentDirectory: () => "",
    getCanonicalFileName: (name) => name,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
    getDefaultLibFileName: () => "lib.d.ts",
    writeFile: () => {},
  }
  const program = ts.createProgram(
    [...files.keys()],
    {
      noLib: true,
      types: [],
      jsx: ts.JsxEmit.ReactJSX,
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
    },
    host,
  )
  return { program, sources }
}

export function findUnadmittedSinks(files: Map<string, string>): string[] {
  const { program, sources } = programOver(files)
  const checker = program.getTypeChecker()
  const parsed = [...files.keys()].map((file) => [file, sources.get(file)!] as const)

  /** Every function-valued member (a method, an accessor, a property holding a function), by name. */
  const members = new Map<string, Target[]>()
  const entries: Target[] = []
  for (const [file, source] of parsed) {
    const collect = (node: ts.Node) => {
      const named = isFunctionLike(node) ? functionName(node) : undefined
      if (named?.member)
        members.set(named.name, [...(members.get(named.name) ?? []), { file, node }])
      if (named && ENTRIES.has(named.name)) entries.push({ file, node })
      ts.forEachChild(node, collect)
    }
    collect(source)
  }

  /** The functions a symbol stands for, aliases and `export default <expression>` followed. */
  const declarationsOf = (symbol: ts.Symbol | undefined): Target[] => {
    if (!symbol) return []
    const resolved = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol
    const targets: Target[] = []
    for (const declaration of resolved.declarations ?? []) {
      if (ts.isExportAssignment(declaration)) {
        targets.push(...targetsOf(declaration.expression, true))
        continue
      }
      const node = functionValueOf(declaration)
      if (node) targets.push({ file: declaration.getSourceFile().fileName, node })
    }
    return targets
  }

  /**
   * The functions `expr` names, by the checker. A member the checker cannot pin to a declaration in
   * a scanned file is every member of that name when called; handed over, it is that too when the
   * checker types it as callable (an interface member, a function-typed field), and nothing when
   * the receiver is untyped or the member is a data field.
   */
  const targetsOf = (expr: ts.Expression, called: boolean): Target[] => {
    const inner = unwrap(expr)
    if (ts.isIdentifier(inner)) {
      // `{ pay }` names a property; its value is what is handed over.
      const symbol = ts.isShorthandPropertyAssignment(inner.parent)
        ? checker.getShorthandAssignmentValueSymbol(inner.parent)
        : checker.getSymbolAtLocation(inner)
      return declarationsOf(symbol)
    }
    if (!ts.isPropertyAccessExpression(inner)) return []
    const symbol = checker.getSymbolAtLocation(inner.name)
    const resolved = declarationsOf(symbol)
    if (resolved.length > 0) return resolved
    const byName = members.get(inner.name.text) ?? []
    if (called) return byName
    if (!symbol) return []
    const callable = checker.getTypeOfSymbolAtLocation(symbol, inner).getCallSignatures().length > 0
    return callable ? byName : []
  }

  const callers = new Map<string, CallSite[]>()
  const sinkSites: CallSite[] = []
  for (const [file, source] of parsed) {
    const siteOf = (node: ts.Node, callee: string): CallSite => {
      const enclosing = enclosingFunction(node)
      return {
        file,
        line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1,
        callee,
        enclosing: keyOf(file, enclosing),
        enclosingName: enclosing ? functionName(enclosing)!.name : MODULE,
        insideEntry: insideEntryCall(node),
      }
    }
    const reachTargets = (site: CallSite, targets: Target[]) => {
      for (const target of targets) {
        const key = keyOf(target.file, target.node)
        // A function's call to itself is no path into it.
        if (key !== site.enclosing) callers.set(key, [...(callers.get(key) ?? []), site])
      }
    }
    const walk = (node: ts.Node) => {
      if (ts.isCallExpression(node)) {
        const callee = lastName(node.expression)
        if (callee) {
          const site = siteOf(node, callee)
          reachTargets(site, targetsOf(node.expression, true))
          if (SINKS.has(callee) && file !== GUARD_FILE) sinkSites.push(site)
        }
      }
      // A member taken out of an object by destructuring is handed over like any alias.
      if (
        ts.isVariableDeclaration(node) &&
        ts.isObjectBindingPattern(node.name) &&
        node.initializer
      ) {
        const type = checker.getTypeAtLocation(node.initializer)
        for (const element of node.name.elements) {
          const name = (element.propertyName ?? element.name).getText()
          reachTargets(siteOf(element, name), declarationsOf(type.getProperty(name)))
        }
      }
      // A reference the audit cannot follow is a path into the function like any call.
      const escaped = escapingReference(node)
      const referenced = escaped === undefined ? undefined : lastName(escaped)
      if (escaped && referenced)
        reachTargets(siteOf(escaped, referenced), targetsOf(escaped, false))
      ts.forEachChild(node, walk)
    }
    walk(source)
  }

  // A function is admitted only when every call to it sits inside an entry's callback or in an
  // admitted function, and there is at least one.
  const admitted = new Set(entries.map((entry) => keyOf(entry.file, entry.node)))
  for (let changed = true; changed; ) {
    changed = false
    for (const [key, sites] of callers) {
      if (admitted.has(key)) continue
      if (sites.every((site) => site.insideEntry || admitted.has(site.enclosing))) {
        admitted.add(key)
        changed = true
      }
    }
  }

  return sinkSites
    .filter((site) => !site.insideEntry && !admitted.has(site.enclosing))
    .map((site) => `${site.file}:${site.line} ${site.callee} in ${site.enclosingName}`)
}

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    return entry.isDirectory() ? sources(path) : /\.tsx?$/.test(path) ? [path] : []
  })
}

const PAY = [
  "pay.ts",
  "export async function pay() { return wallet.sendTx(payload) }\nexport default pay",
] as const
const PAY_FLAGGED = ["pay.ts:1 sendTx in pay"]

describe("session admission call sites", () => {
  it("every sink in the web wallet reaches an admitted entry point", () => {
    const root = fileURLToPath(new URL("../src/", import.meta.url))
    const files = new Map(
      sources(root).map((path) => [relative(root, path), readFileSync(path, "utf8")]),
    )
    expect(findUnadmittedSinks(files)).toEqual([])
  })

  it("flags an sdk helper called outside every admitted path", () => {
    const files = new Map([
      ["pay.ts", "export async function payOut(svc, x) { return svc.sendTokenSponsored(x) }"],
      ["screen.ts", 'import { payOut } from "./pay"\nexport const onClick = () => payOut(svc, 1)'],
    ])
    expect(findUnadmittedSinks(files)).toEqual(["pay.ts:1 sendTokenSponsored in payOut"])
  })

  it("accepts a helper whose callers reach an entry through the source", () => {
    const files = new Map([
      ["pay.ts", "export async function payOut(svc, x) { return svc.sendTokenSponsored(x) }"],
      [
        "screen.ts",
        'import { payOut } from "./pay"\nexport const onClick = () => runOperation(input, async () => payOut(svc, 1))',
      ],
    ])
    expect(findUnadmittedSinks(files)).toEqual([])
  })

  it("flags a helper reached from a bare site as well as from inside an entry", () => {
    const files = new Map([
      ["pay.ts", "export async function payOut(svc, x) { return svc.sendTokenSponsored(x) }"],
      [
        "screen.ts",
        [
          'import { payOut } from "./pay"',
          "export const onClick = () => runOperation(input, async () => payOut(svc, 1))",
          "export const onRetry = () => payOut(svc, 2)",
        ].join("\n"),
      ],
    ])
    expect(findUnadmittedSinks(files)).toEqual(["pay.ts:1 sendTokenSponsored in payOut"])
  })

  it("a local value sharing a function's name is no path into it", () => {
    const files = new Map([
      ["pay.ts", "export async function payOut(svc, x) { return svc.sendTokenSponsored(x) }"],
      [
        "screen.ts",
        'import { payOut } from "./pay"\nexport const onClick = () => runOperation(input, async () => payOut(svc, 1))',
      ],
      ["other.ts", "export const other = (payOut) => { format(payOut); return payOut(2) }"],
    ])
    expect(findUnadmittedSinks(files)).toEqual([])
  })

  it("follows renamed, default and namespace imports, barrels, class fields, destructuring and aliases", () => {
    const admittedCaller =
      'import { pay } from "./pay"\nexport const send = () => runOperation(input, () => pay())'
    const variants: Record<string, [string, string][]> = {
      renamed: [["b.ts", 'import { pay as p } from "./pay"\nexport const b = () => p()']],
      namespace: [["b.ts", 'import * as m from "./pay"\nexport const b = () => m.pay()']],
      default: [["b.ts", 'import pay from "./pay"\nexport const b = () => pay()']],
      barrel: [
        ["barrel.ts", 'export { pay as payNow } from "./pay"'],
        ["b.ts", 'import { payNow } from "./barrel"\nexport const b = () => payNow()'],
      ],
      wildcard: [
        ["barrel.ts", 'export * from "./pay"'],
        ["b.ts", 'import { pay } from "./barrel"\nexport const b = () => pay()'],
      ],
      alias: [
        ["b.ts", 'import { pay } from "./pay"\nconst handler = pay\nexport const b = handler'],
      ],
      defaultBarrel: [
        ["barrel.ts", 'export { default } from "./pay"'],
        ["b.ts", 'import pay from "./barrel"\nexport const b = () => pay()'],
      ],
      defaultAlias: [["b.ts", 'import { default as p } from "./pay"\nexport const b = () => p()']],
      classField: [["b.ts", 'import { pay } from "./pay"\nexport class B { onClick = pay }']],
      destructured: [
        ["b.ts", 'import * as m from "./pay"\nconst { pay } = m\nexport const b = pay'],
      ],
      namespaceBarrel: [
        ["barrel.ts", 'export * as ns from "./pay"'],
        ["b.ts", 'import { ns } from "./barrel"\nexport const b = () => ns.pay()'],
      ],
      importedThenDefault: [
        ["barrel.ts", 'import { pay } from "./pay"\nexport { pay as default }'],
        ["b.ts", 'import pay from "./barrel"\nexport const b = () => pay()'],
      ],
      importedThenNamed: [
        ["barrel.ts", 'import { pay } from "./pay"\nexport { pay }'],
        ["b.ts", 'import { pay } from "./barrel"\nexport const b = () => pay()'],
      ],
      castField: [
        [
          "b.ts",
          'import { pay } from "./pay"\nexport class B { onClick = pay as () => Promise<void> }',
        ],
      ],
      defaultOfImport: [
        ["barrel.ts", 'import { pay } from "./pay"\nexport default pay'],
        ["b.ts", 'import pay from "./barrel"\nexport const b = () => pay()'],
      ],
      nestedNamespace: [
        ["inner.ts", 'export * as n from "./pay"'],
        ["barrel.ts", 'export * as m from "./inner"'],
        ["b.ts", 'import { m } from "./barrel"\nexport const b = () => m.n.pay()'],
      ],
      twoBarrels: [
        ["inner.ts", 'export { pay as payNow } from "./pay"'],
        ["barrel.ts", 'export { payNow as payLater } from "./inner"'],
        ["b.ts", 'import { payLater } from "./barrel"\nexport const b = () => payLater()'],
      ],
      exportedMember: [
        ["barrel.ts", 'import * as ns from "./pay"\nexport default ns.pay'],
        ["b.ts", 'import p from "./barrel"\nexport const b = () => p()'],
      ],
      assigned: [
        [
          "b.ts",
          'import { pay } from "./pay"\nexport const b = (target) => { target.handler = pay }',
        ],
      ],
      returned: [["b.ts", 'import { pay } from "./pay"\nexport function b() { return pay }']],
      arrowBody: [["b.ts", 'import { pay } from "./pay"\nexport const b = () => pay']],
      shorthand: [
        ["b.ts", 'import { pay } from "./pay"\nexport const b = () => register({ pay })'],
      ],
      listed: [["b.ts", 'import { pay } from "./pay"\nexport const b = () => register([pay])']],
    }
    for (const [variant, extra] of Object.entries(variants)) {
      const files = new Map<string, string>([PAY, ["a.ts", admittedCaller], ...extra])
      expect(findUnadmittedSinks(files), variant).toEqual(PAY_FLAGGED)
    }
    const clean = new Map<string, string>([PAY, ["a.ts", admittedCaller]])
    expect(findUnadmittedSinks(clean)).toEqual([])
  })

  it("accepts the SIPA broadcast beneath a background proof and the refuel beneath its entry", () => {
    const files = new Map([
      [
        "gateway.ts",
        [
          "class Gateway {",
          "  publish() { return trackBackgroundProve(() => this.runPublish()) }",
          "  private async runPublish() { await this.broadcastSipa(); maybeRefuelFpc({}) }",
          "  private async broadcastSipa() { await wallet.sendTx(payload) }",
          "}",
        ].join("\n"),
      ],
      ["refuel.ts", "export function maybeRefuelFpc(deps) { void service.maybeRefuel(deps.fpc) }"],
    ])
    expect(findUnadmittedSinks(files)).toEqual([])
  })

  it("a member called through an untyped receiver is judged by every caller of the function calling it", () => {
    const files = new Map([
      [
        "flows.ts",
        [
          "export function runBurn(input) { return input.burn(record) }",
          "export const withdraw = () => runOperation(input, () => runBurn({ burn: (r) => svc.exitToL1PrivateSponsored(r) }))",
          "export const retry = () => runBurn({ burn: (r) => svc.exitToL1PrivateSponsored(r) })",
        ].join("\n"),
      ],
    ])
    expect(findUnadmittedSinks(files)).toEqual(["flows.ts:3 exitToL1PrivateSponsored in burn"])
    const admittedOnly = new Map([
      [
        "flows.ts",
        [
          "export function runBurn(input) { return input.burn(record) }",
          "export const withdraw = () => runOperation(input, () => runBurn({ burn: (r) => svc.exitToL1PrivateSponsored(r) }))",
        ].join("\n"),
      ],
    ])
    expect(findUnadmittedSinks(admittedOnly)).toEqual([])
  })

  it("a function handed over from a typed receiver counts as a caller: a method, a class field, an object property", () => {
    const cases: Record<string, { declared: string[]; escape: string }> = {
      method: {
        declared: [
          "export class Sender { async pay() { return wallet.sendTx(payload) } }",
          "export const send = (s: Sender) => runOperation(input, () => s.pay())",
        ],
        escape: "export const other = (s: Sender) => registerHandler(s.pay)",
      },
      field: {
        declared: [
          "export class Sender { pay = () => wallet.sendTx(payload) }",
          "export const send = (s: Sender) => runOperation(input, () => s.pay())",
        ],
        escape: "export const other = (s: Sender) => registerHandler(s.pay)",
      },
      property: {
        declared: [
          "export const steps = { pay: () => wallet.sendTx(payload) }",
          "export const send = () => runOperation(input, () => steps.pay())",
        ],
        escape: "export const other = () => registerHandler(steps.pay)",
      },
    }
    for (const [variant, { declared, escape }] of Object.entries(cases)) {
      const admittedOnly = new Map([["b.ts", declared.join("\n")]])
      expect(findUnadmittedSinks(admittedOnly), variant).toEqual([])
      const escaped = new Map([["b.ts", [...declared, escape].join("\n")]])
      expect(findUnadmittedSinks(escaped), variant).toEqual(["b.ts:1 sendTx in pay"])
    }
    // A member of a receiver the checker cannot type (`quote.burn`) handed over is no path into a
    // same-named property function.
    const untyped = new Map([
      [
        "flows.ts",
        [
          "export function runBurn(input) { return input.burn(record) }",
          "export const withdraw = () => runOperation(input, () => runBurn({ burn: (r) => svc.exitToL1PrivateSponsored(r) }))",
          "export const quoteOf = (quote) => ({ burn: quote.burn })",
        ].join("\n"),
      ],
    ])
    expect(findUnadmittedSinks(untyped)).toEqual([])
  })

  it("a callable the checker types but no scanned file declares is handed over to every member of that name", () => {
    const declared = [
      "interface Gateway { publish(): Promise<void> }",
      "class Live implements Gateway { async publish() { await wallet.sendTx(payload) } }",
      "export const send = (g: Live) => runOperation(input, () => g.publish())",
    ]
    expect(findUnadmittedSinks(new Map([["b.ts", declared.join("\n")]]))).toEqual([])
    const escaped = [...declared, "export const other = (g: Gateway) => registerHandler(g.publish)"]
    expect(findUnadmittedSinks(new Map([["b.ts", escaped.join("\n")]]))).toEqual([
      "b.ts:2 sendTx in publish",
    ])
    // A typed data field handed over is no path into a function sharing its name.
    const field = [...declared, "export const other = (q: { publish: bigint }) => log(q.publish)"]
    expect(findUnadmittedSinks(new Map([["b.ts", field.join("\n")]]))).toEqual([])
  })

  it("flags a helper handed to a JSX handler or evaluated eagerly, and accepts one handed to an entry as its callback", () => {
    const handler = new Map<string, string>([
      PAY,
      [
        "screen.tsx",
        [
          'import { pay } from "./pay"',
          "export const A = () => <button onClick={pay} />",
          "export const onSend = () => runOperation(input, pay)",
        ].join("\n"),
      ],
    ])
    expect(findUnadmittedSinks(handler)).toEqual(PAY_FLAGGED)
    const eager = new Map<string, string>([
      PAY,
      [
        "screen.ts",
        'import { pay } from "./pay"\nexport const onSend = () => runOperation(input, pay())',
      ],
    ])
    expect(findUnadmittedSinks(eager)).toEqual(PAY_FLAGGED)
    const callback = new Map<string, string>([
      PAY,
      [
        "screen.ts",
        'import { pay } from "./pay"\nexport const onSend = () => runOperation(input, pay)',
      ],
    ])
    expect(findUnadmittedSinks(callback)).toEqual([])
  })

  it("flags a top-level send", () => {
    const files = new Map([["boot.ts", "void wallet.sendTx(payload)"]])
    expect(findUnadmittedSinks(files)).toEqual(["boot.ts:1 sendTx in <module>"])
  })
})
