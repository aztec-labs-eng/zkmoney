import type { Meta, StoryObj } from "@storybook/react-vite"
import {
  AccountPill,
  GradientInitialAvatar,
  SearchField,
  TopBar,
  TopNavIconButton,
} from "@obsidion/web-ds"

const actions = (
  <>
    <TopNavIconButton variant="outline" icon="bell" ariaLabel="Notifications" />
    <TopNavIconButton variant="outline" icon="qr-code" ariaLabel="Show QR code" />
    <AccountPill
      name="brave-otter-42"
      domain=".zk.money"
      avatar={<GradientInitialAvatar name="brave-otter-42" size={32} />}
      ariaLabel="Account"
    />
  </>
)

const meta = {
  title: "Navigation/TopBar",
  component: TopBar,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof TopBar>

export default meta
type Story = StoryObj<typeof meta>

/** The action bar over the 980px content area. */
export const Desktop: Story = {
  args: { children: actions },
  decorators: [(Story) => <div style={{ width: 980 }}>{Story()}</div>],
}

const banner = (
  <span
    style={{
      display: "grid",
      gridTemplateColumns: "fit-content(100%) minmax(0, 1fr)",
      columnGap: 6,
      padding: "8px 16px",
      borderRadius: "0 0 16px 16px",
      background: "var(--surface-raised)",
      whiteSpace: "nowrap",
    }}
  >
    <strong style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
      Moving funds $10.31 to Savings
    </strong>
    <span style={{ overflow: "hidden", textOverflow: "ellipsis", color: "var(--text-secondary)" }}>
      Keep this tab open, I'm still working on it.
    </span>
  </span>
)

/** A tab hung from the top edge, centered left of the actions: its hint gives way first, then it wraps under them. */
export const WithBanner: Story = {
  args: { children: actions, banner },
  decorators: [
    (Story) => <div style={{ width: 760, resize: "horizontal", overflow: "auto" }}>{Story()}</div>,
  ],
}

/** At phone width the search leads and the account pill shows only its avatar. */
export const Phone: Story = {
  args: {
    leading: <SearchField placeholder="Search @tag" aria-label="Search tag" suffix=".zk.money" />,
    children: (
      <>
        <TopNavIconButton variant="outline" icon="bell" ariaLabel="Notifications" />
        <AccountPill
          name="brave-otter-42"
          avatar={<GradientInitialAvatar name="brave-otter-42" size={32} />}
          ariaLabel="Account"
        />
      </>
    ),
  },
  decorators: [(Story) => <div style={{ width: 402 }}>{Story()}</div>],
}

/** A leading that grows: it fills the room left of the actions, and wraps under them below 320px. */
export const LeadingGrows: Story = {
  args: {
    leadingGrows: true,
    leading: (
      <span
        style={{
          flex: 1,
          minWidth: 320,
          padding: "10px 16px",
          borderRadius: "var(--radius-full)",
          background: "var(--gradient-check)",
          color: "var(--on-brand-text-primary)",
        }}
      >
        A campaign pill
      </span>
    ),
    children: actions,
  },
  decorators: [
    (Story) => <div style={{ width: 980, resize: "horizontal", overflow: "auto" }}>{Story()}</div>,
  ],
}
