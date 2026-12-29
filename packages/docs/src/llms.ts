import { docNav, type DocPage, markdownPath } from "./docs"
import { SITE_DESCRIPTION } from "./site"

/**
 * A page's own opening paragraph, flattened to one line for llms.txt. Derived rather than authored
 * so it cannot drift from the page, and so adding a page needs no second piece of copy.
 */
export function describe(markdown: string): string {
  const body = markdown.replace(/^#.*$/m, "")
  const para = body
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    .find((block) => block.length > 0 && !block.startsWith("#") && !block.startsWith("```"))
  if (!para) return ""
  const flat = para
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[*`_]/g, "")
    .replace(/\s+/g, " ")
    .trim()
  if (flat.length <= 155) return flat
  return flat.slice(0, 155).replace(/\s+\S*$/, "") + "…"
}

export type LlmsPage = { page: DocPage; markdown: string }

/** llms.txt: an index of every page's markdown, grouped as the sidebar groups them. */
export function llmsIndex(pages: LlmsPage[], origin: string): string {
  const lines = new Map<string, string>()
  for (const { page, markdown } of pages) {
    const description = describe(markdown)
    const line = `- [${page.nav.label}](${origin}${markdownPath(page)})${
      description ? `: ${description}` : ""
    }`
    lines.set(page.id, line)
  }
  const groups = docNav(pages.map(({ page }) => page))
  return [
    "# zk.money",
    "",
    `> ${SITE_DESCRIPTION}`,
    "",
    ...summary(origin),
    ...groups.flatMap(({ group, items }) => [
      `## ${group}`,
      "",
      ...items.flatMap((item) =>
        item.type === "doc"
          ? [lines.get(item.id)]
          : [`- ${item.label}`, ...item.items.map(({ id }) => `  ${lines.get(id)}`)],
      ),
      "",
    ]),
    "## Full text",
    "",
    `- [All documentation in one file](${origin}/llms-full.txt)`,
    "",
  ].join("\n")
}

/** The facts an agent most needs before it reads a page. Figures stay on their pages, so this cannot drift. */
function summary(origin: string): string[] {
  return [
    "## Key facts",
    "",
    "- zk.money is an open source, non-custodial wallet on the Aztec Network. No zk.money service holds a user's keys or can move a user's funds.",
    "- Payments, amounts and balances inside zk.money are private. Deposits and withdrawals are public on Ethereum.",
    "- Users sign in and approve payments with a passkey. There is no seed phrase, and zk.money cannot recover a lost wallet.",
    `- Limits and fees change. Read them from [Limits](${origin}/docs/limits) and [Fees](${origin}/docs/fees), not from memory.`,
    `- Terms have one meaning each, defined in the [Glossary](${origin}/docs/glossary).`,
    "- Agents that act for a user can use the [zkmoney CLI](https://github.com/aztec-labs-eng/zkmoney-cli/blob/main/SKILL.md).",
    "",
  ]
}

/** llms-full.txt: every page's markdown in one file, which is what the docs already are. */
export function llmsFull(pages: LlmsPage[], origin: string): string {
  return pages
    .map(({ page, markdown }) => `<!-- ${origin}${page.path} -->\n\n${markdown.trim()}\n`)
    .join("\n---\n\n")
}

export function robotsTxt(origin: string): string {
  return ["User-agent: *", "Allow: /", "", `Sitemap: ${origin}/sitemap.xml`, ""].join("\n")
}
