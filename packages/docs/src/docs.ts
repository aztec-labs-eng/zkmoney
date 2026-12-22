export type DocPage = {
  id: string
  path: string
  title: string
  nav: { group: string; label: string; section?: string }
}

export const FAQ_DOC_ID = "faq"

export function docPages({ faq }: { faq: boolean }): DocPage[] {
  return [
    {
      id: "index",
      path: "/docs",
      title: "zk.money documentation",
      nav: { group: "Overview", label: "Overview" },
    },
    ...(faq
      ? [
          {
            id: FAQ_DOC_ID,
            path: "/docs/faq",
            title: "FAQ — zk.money",
            nav: { group: "Overview", label: "FAQ" },
          },
        ]
      : []),
    page("get-started", "Get started", "Using zk.money"),
    page("passkeys", "Passkeys", "Using zk.money"),
    page("deposit", "Deposit", "Using zk.money"),
    page("send-and-receive", "Send and receive", "Using zk.money"),
    page("withdraw", "Withdraw", "Using zk.money"),
    page("savings", "Savings", "Using zk.money"),
    page("investments", "Investments", "Using zk.money"),
    page("trust", "Trust model", "About the system"),
    page("privacy", "Privacy", "About the system"),
    page("limits", "Limits", "About the system", { section: "Limits and fees" }),
    page("fees", "Fees", "About the system", { section: "Limits and fees" }),
    page("address-screening", "Address screening", "About the system", {
      section: "Limits and fees",
    }),
    page("exit", "Exiting zk.money", "About the system", { title: "Exiting zk.money" }),
    page("upgrades", "Upgrades", "About the system"),
    page("glossary", "Glossary", "About the system"),
    desktopPage("desktop-app", "What is the desktop app?"),
    desktopPage("desktop", "Run the desktop app"),
    desktopPage("how-it-works", "How the desktop app works"),
    page("run-an-enclave", "How to run an enclave", "Run zk.money locally"),
    page("run-a-relayer", "How to run a relayer", "Run zk.money locally"),
    page("cli", "zkmoney CLI", "Run zk.money locally"),
    {
      id: "privacy-policy",
      path: "/privacy-policy",
      title: "Privacy Policy — zk.money",
      nav: { group: "Legal", label: "Privacy Policy" },
    },
    {
      id: "terms",
      path: "/terms",
      title: "Terms of Use — zk.money",
      nav: { group: "Legal", label: "Terms of Use" },
    },
  ]
}

function page(
  id: string,
  label: string,
  group: string,
  { title = `${label} — zk.money`, section }: { title?: string; section?: string } = {},
): DocPage {
  return { id, path: `/docs/${id}`, title, nav: { group, label, section } }
}

function desktopPage(id: string, label: string): DocPage {
  return page(id, label, "Run zk.money locally", { section: "Desktop app" })
}

export type NavItem = { type: "doc"; id: string; label: string }
type NavSection = { type: "category"; label: string; collapsible: false; items: NavItem[] }
export type NavGroup = { group: string; items: (NavItem | NavSection)[] }

export function docNav(pages: DocPage[]): NavGroup[] {
  const groups = new Map<string, NavGroup>()
  for (const { id, nav } of pages) {
    const { group, label, section } = nav
    const category = groups.get(group) ?? { group, items: [] }
    groups.set(group, category)
    const { items } = category
    const item: NavItem = { type: "doc", id, label }
    const last = items.at(-1)
    if (!section) items.push(item)
    else if (last?.type === "category" && last.label === section) last.items.push(item)
    else items.push({ type: "category", label: section, collapsible: false, items: [item] })
  }
  return [...groups.values()]
}
