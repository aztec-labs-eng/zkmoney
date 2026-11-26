import type { Meta, StoryObj } from "@storybook/react-vite"
import { Section, SectionHeader } from "@obsidion/web-ds"

const meta = {
  title: "Rows & Lists/Section",
  component: Section,
} satisfies Meta<typeof Section>

export default meta
type Story = StoryObj<typeof meta>

const tile = { height: 72, borderRadius: 16, background: "rgba(255, 255, 255, 0.03)" }

/** Two sections of a page, as Accounts and Explore: 12px under each title, 24px between them. */
export const TwoSections: Story = {
  render: () => (
    <div
      style={{ display: "flex", flexDirection: "column", gap: "var(--section-gap)", width: 420 }}
    >
      <Section>
        <SectionHeader title="Accounts" />
        <div style={tile} />
      </Section>
      <Section>
        <SectionHeader title="Explore" />
        <div style={tile} />
      </Section>
    </div>
  ),
}
