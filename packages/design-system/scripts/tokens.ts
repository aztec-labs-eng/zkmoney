/*
 * Writes the design tokens into styles.css: the dark theme's :root rule, the light theme's rule and the
 * zkm-type classes, from @obsidion/design-core. `pnpm tokens:write` rewrites them; the package's tests fail
 * when they differ from what it would write.
 */
import { readFileSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import {
  drawnOn,
  textStyles,
  tokenGroups,
  type TextStyle,
  type Token,
} from "@obsidion/design-core/tokens"

/** Prettier 2, which formats the repository and ships no types. */
const prettier = createRequire(import.meta.url)("prettier") as {
  format(source: string, options: object): string
  resolveConfig: { sync(file: string): object | null }
}

export const stylesheet = join(dirname(fileURLToPath(import.meta.url)), "../src/styles/styles.css")

const css = (value: string) => value.replace(/\{([a-z0-9-]+)\}/g, "var(--$1)")
const web = (tokens: Readonly<Record<string, Token>>) =>
  Object.entries(tokens).filter(([, token]) => drawnOn(token, "web"))

function darkRule() {
  const groups = tokenGroups.flatMap((group) => {
    const lines = web(group.tokens).flatMap(([name, token]) => [
      ...(token.lead === undefined ? [] : [`  /* ${token.lead} */`]),
      `  --${name}: ${css(token.value)};${token.note === undefined ? "" : ` /* ${token.note} */`}`,
    ])
    return lines.length ? [[`  /* ---- ${group.title} ---- */`, ...lines].join("\n")] : []
  })
  return `:root {\n${groups.join("\n\n")}\n}`
}

/** The light theme's overrides, each group's -rgb channels first. */
function lightRule() {
  const groups = tokenGroups.flatMap((group) => {
    const lines = web(group.tokens)
      .sort(([a], [b]) => Number(b.endsWith("-rgb")) - Number(a.endsWith("-rgb")))
      .flatMap(([name, token]) =>
        token.light === undefined ? [] : [`  --${name}: ${css(token.light)};`],
      )
    if (!lines.length) return []
    const note: string | undefined = "lightNote" in group ? group.lightNote : undefined
    return [[...(note === undefined ? [] : [`  /* ${note} */`]), ...lines].join("\n")]
  })
  return `:root[data-theme="light"] {\n${["  color-scheme: light;", ...groups].join("\n\n")}\n}`
}

function typeRules() {
  return Object.entries(textStyles as Record<string, TextStyle>)
    .filter(([, style]) => drawnOn(style, "web"))
    .map(([name, style]) => {
      if (style.lineHeight === undefined)
        throw new Error(`The web's text style ${name} needs a lineHeight`)
      return [
        `.zkm-type-${name} {`,
        `  font-family: var(--${style.font});`,
        `  font-size: ${style.size}px;`,
        `  font-weight: ${style.weight};`,
        `  line-height: ${style.lineHeight};`,
        "}",
      ].join("\n")
    })
    .join("\n")
}

/** The lines `[start, end)` of the rule opening at `selector`, through its closing brace. */
function rule(lines: readonly string[], selector: string): [number, number] {
  const start = lines.indexOf(`${selector} {`)
  if (start < 0) throw new Error(`styles.css has no ${selector} rule`)
  return [start, lines.indexOf("}", start) + 1]
}

/** The lines of the zkm-type classes: one run of rules, each opening with a .zkm-type- selector. */
function typeRun(lines: readonly string[]): [number, number] {
  const start = lines.findIndex((line) => line.startsWith(".zkm-type-"))
  if (start < 0) throw new Error("styles.css has no zkm-type classes")
  let end = start
  while (lines[end]?.startsWith(".zkm-type-")) end = lines.indexOf("}", end) + 1
  return [end > start ? start : -1, end]
}

/** styles.css with its token rules and type classes as @obsidion/design-core writes them. */
export function writeTokens(source: string): string {
  const options = { ...prettier.resolveConfig.sync(stylesheet), parser: "css" }
  const format = (text: string) => prettier.format(text, options).trimEnd().split("\n")
  const lines = source.split("\n")
  const regions = [
    [rule(lines, ":root"), format(darkRule())],
    [rule(lines, ':root[data-theme="light"]'), format(lightRule())],
    [typeRun(lines), format(typeRules())],
  ] as const
  for (const [[start, end], text] of [...regions].sort(([[a]], [[b]]) => b - a))
    lines.splice(start, end - start, ...text)
  return lines.join("\n")
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(stylesheet, writeTokens(readFileSync(stylesheet, "utf8")))
}
