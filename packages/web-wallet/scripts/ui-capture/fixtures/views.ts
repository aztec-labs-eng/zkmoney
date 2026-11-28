/** The capture server's index page: a link to every sign-up mock and backup passkey fixture. */
import { onboardingMockLinks } from "../../../src/app/onboardingMockLinks"
import { ONBOARDING_MOCK_NAMES } from "../../../src/dev/mockOnboarding"
import { BACKUP_FIXTURES } from "./backup-passkey"

interface Plan {
  scenario: string
  path: string
  steps: { path?: string }[]
}
interface Group {
  title: string
  note?: string
  rows: { name: string; links: { label: string; href: string }[] }[]
}

const signup: Group = {
  title: "Sign-up",
  rows: Object.entries(onboardingMockLinks(ONBOARDING_MOCK_NAMES)).map(([name, links]) => ({
    name,
    links,
  })),
}

const byScreen = new Map<string, string[]>()
for (const [name, fixture] of Object.entries(BACKUP_FIXTURES))
  byScreen.set(fixture.screen, [...(byScreen.get(fixture.screen) ?? []), name])
const settings: Group = {
  title: "Settings backup passkey",
  note: "Each link opens Settings. Tap Passkeys to see the screen.",
  rows: [...byScreen].map(([screen, names]) => ({
    name: screen,
    links: names.map((name) => ({
      label: name,
      href: `/settings?demo=activity&flowFixture=success&backupFixture=${name}`,
    })),
  })),
}

const bellPlans = import.meta.glob<Plan>("../plans/backup-bell/*.json", {
  eager: true,
  import: "default",
})
const bell: Group = {
  title: "Bell on Home",
  note: "Each link opens Home. Tap the bell.",
  rows: Object.entries(bellPlans).map(([file, plan]) => ({
    name: file.replace(/^.*\/|\.json$/g, ""),
    links: [plan.path, ...plan.steps.flatMap((step) => step.path ?? [])].map((path) => {
      const url = new URL(path, location.origin)
      url.searchParams.set("demo", plan.scenario)
      const { searchParams: q } = url
      return {
        label: [q.get("backupFixture"), q.get("previousFixture")].filter(Boolean).join(" + "),
        href: url.pathname + url.search,
      }
    }),
  })),
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text?: string) => {
  const node = document.createElement(tag)
  if (text !== undefined) node.textContent = text
  return node
}

const style = el(
  "style",
  `body { font: 14px/1.5 system-ui, sans-serif; margin: 0 auto; max-width: 960px; padding: 24px 16px; }
h1 { font-size: 20px; } h2 { font-size: 16px; margin: 32px 0 4px; }
p { margin: 0 0 8px; opacity: 0.7; }
table { border-collapse: collapse; width: 100%; }
th, td { border-top: 1px solid color-mix(in srgb, currentColor 15%, transparent); padding: 6px 8px 6px 0; text-align: left; vertical-align: top; }
th { font-weight: 600; white-space: nowrap; width: 1%; padding-right: 24px; }
a { display: inline-block; margin-right: 12px; }`,
)
document.head.append(style)
document.body.append(el("h1", "Mock views"))
for (const group of [signup, settings, bell]) {
  document.body.append(el("h2", group.title))
  if (group.note) document.body.append(el("p", group.note))
  const table = el("table")
  for (const row of group.rows) {
    const tr = el("tr")
    const td = el("td")
    for (const link of row.links) {
      const a = el("a", link.label)
      a.href = link.href
      a.target = "_blank"
      a.rel = "noopener"
      td.append(a)
    }
    tr.append(el("th", row.name), td)
    table.append(tr)
  }
  document.body.append(table)
}
