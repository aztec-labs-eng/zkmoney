import { readFileSync, readdirSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { join } from "node:path"
import ts from "typescript"
import { expect, it } from "vitest"
import { exportErrorReport } from "../src/posthog/errorReportExport.js"

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    return entry.isDirectory() ? files(path) : /\.tsx?$/.test(path) ? [path] : []
  })
}

function walk(node: ts.Node, visit: (node: ts.Node) => void) {
  visit(node)
  ts.forEachChild(node, (child) => walk(child, visit))
}

it("exports the static report vocabulary used by the real web-wallet callers", () => {
  const contexts = new Set(["action", "unhandled"])
  const titles = new Set(["Unexpected error"])
  const root = fileURLToPath(new URL("../../../web-wallet/src/", import.meta.url))
  for (const path of files(root)) {
    if (path.endsWith("/errors/errorModal.ts") || path.endsWith("/ui/hooks.ts")) continue
    const text = readFileSync(path, "utf8")
    if (!/showReportableError|showErrorModal|useAsyncAction/.test(text)) continue
    const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true)
    const variables = new Map<string, ts.Expression>()
    const runners = new Set<string>()
    walk(source, (node) => {
      if (!ts.isVariableDeclaration(node) || !node.initializer) return
      if (ts.isIdentifier(node.name)) variables.set(node.name.text, node.initializer)
      if (
        ts.isCallExpression(node.initializer) &&
        node.initializer.expression.getText(source) === "useAsyncAction"
      ) {
        if (ts.isObjectBindingPattern(node.name)) {
          for (const binding of node.name.elements) {
            if ((binding.propertyName ?? binding.name).getText(source) === "run")
              runners.add(binding.name.getText(source))
          }
        } else runners.add(`${node.name.getText(source)}.run`)
      }
    })
    const strings = (node: ts.Expression): string[] => {
      if (ts.isStringLiteralLike(node)) return [node.text]
      if (ts.isConditionalExpression(node))
        return [...strings(node.whenTrue), ...strings(node.whenFalse)]
      if (
        ts.isAsExpression(node) ||
        ts.isParenthesizedExpression(node) ||
        ts.isSatisfiesExpression(node)
      )
        return strings(node.expression)
      if (ts.isIdentifier(node) && variables.has(node.text))
        return strings(variables.get(node.text)!)
      if (ts.isElementAccessExpression(node)) return strings(node.expression)
      if (ts.isObjectLiteralExpression(node))
        return node.properties.flatMap((p) =>
          ts.isPropertyAssignment(p) ? strings(p.initializer) : [],
        )
      throw new Error(
        `Review the report export policy for dynamic vocabulary at ${path}: ${node.getText(
          source,
        )}`,
      )
    }
    const property = (node: ts.Expression | undefined, key: string) =>
      node && ts.isObjectLiteralExpression(node)
        ? node.properties.find(
            (p): p is ts.PropertyAssignment =>
              ts.isPropertyAssignment(p) && p.name.getText(source) === key,
          )?.initializer
        : undefined
    walk(source, (node) => {
      if (!ts.isCallExpression(node)) return
      const name = node.expression.getText(source)
      if (name === "showReportableError") {
        strings(node.arguments[1]).forEach((v) => contexts.add(v))
        const title = property(node.arguments[2], "title")
        if (title) strings(title).forEach((v) => titles.add(v))
      } else if (
        name === "showErrorModal" &&
        property(node.arguments[0], "showReport")?.kind === ts.SyntaxKind.TrueKeyword
      ) {
        const context = property(node.arguments[0], "context")
        const title = property(node.arguments[0], "title")
        if (context) strings(context).forEach((v) => contexts.add(v))
        if (title) strings(title).forEach((v) => titles.add(v))
      } else if (runners.has(name)) {
        const context = node.arguments[2] ?? node.arguments[1]
        if (context) strings(context).forEach((v) => contexts.add(v))
      }
    })
  }
  const row = {
    posthog_uuid: "64d29034-0510-4e84-89bc-30dca6bd9339",
    created_at: new Date(),
    report_environment: "staging" as const,
    title: "Unexpected error",
    message: "unknown",
    detail: null,
    context: null,
    platform: "web",
    app_version: "dev",
  }
  const missingContexts = [...contexts].filter(
    (context) => exportErrorReport({ ...row, context }).properties.context !== context,
  )
  const missingTitles = [...titles].filter(
    (title) => exportErrorReport({ ...row, title }).properties.title !== title,
  )
  expect({ missingContexts, missingTitles }).toEqual({ missingContexts: [], missingTitles: [] })
})

it("exports the static metadata and vocabulary used by the real campaign callers", () => {
  const contexts = new Set<string>()
  const titles = new Set<string>()
  const metadata: Record<string, string> = {}
  const root = fileURLToPath(new URL("../../../launch-campaign-web/src/", import.meta.url))
  for (const path of files(root)) {
    const text = readFileSync(path, "utf8")
    if (!/CampaignReportContext|ReportErrorLink|postUsage/.test(text)) continue
    const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true)
    const literal = (node: ts.Node | undefined): string => {
      if (node && ts.isStringLiteralLike(node)) return node.text
      throw new Error(
        `Review dynamic campaign report vocabulary at ${path}: ${node?.getText(source)}`,
      )
    }
    walk(source, (node) => {
      if (ts.isTypeAliasDeclaration(node) && node.name.text === "CampaignReportContext") {
        if (!ts.isUnionTypeNode(node.type)) throw new Error("Review CampaignReportContext")
        for (const member of node.type.types) {
          contexts.add(literal(ts.isLiteralTypeNode(member) ? member.literal : member))
        }
      }
      if (
        (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) &&
        node.tagName.getText(source) === "ReportErrorLink"
      ) {
        for (const attribute of node.attributes.properties) {
          if (!ts.isJsxAttribute(attribute)) continue
          const key = attribute.name.getText(source)
          if (key !== "context" && key !== "title") continue
          const value = attribute.initializer
          const expression = value && ts.isJsxExpression(value) ? value.expression : value
          // Interpolated titles contain error text and are intentionally omitted from exports.
          if (key === "title" && expression && ts.isTemplateExpression(expression)) continue
          const text = literal(expression)
          const vocabulary = key === "context" ? contexts : titles
          vocabulary.add(text)
        }
      }
      if (
        ts.isCallExpression(node) &&
        node.expression.getText(source) === "postUsage" &&
        node.arguments[0] &&
        ts.isStringLiteral(node.arguments[0]) &&
        node.arguments[0].text === "/error-reports"
      ) {
        const body = node.arguments[1]
        if (!body || !ts.isObjectLiteralExpression(body))
          throw new Error("Review campaign report body")
        for (const property of body.properties) {
          if (!ts.isPropertyAssignment(property)) continue
          const key = property.name.getText(source)
          if (key === "platform" || key === "app_version")
            metadata[key] = literal(property.initializer)
        }
      }
    })
  }
  expect(contexts.size).toBeGreaterThan(0)
  expect(titles.size).toBeGreaterThan(0)
  expect(Object.keys(metadata).sort()).toEqual(["app_version", "platform"])
  const row = {
    posthog_uuid: "64d29034-0510-4e84-89bc-30dca6bd9339",
    created_at: new Date(),
    report_environment: "staging" as const,
    title: "Unexpected error",
    message: "unknown",
    detail: null,
    context: null,
    platform: metadata.platform,
    app_version: metadata.app_version,
  }
  expect(exportErrorReport(row).properties).toMatchObject(metadata)
  const missingContexts = [...contexts].filter(
    (context) => exportErrorReport({ ...row, context }).properties.context !== context,
  )
  const missingTitles = [...titles].filter(
    (title) => exportErrorReport({ ...row, title }).properties.title !== title,
  )
  expect({ missingContexts, missingTitles }).toEqual({ missingContexts: [], missingTitles: [] })
})
