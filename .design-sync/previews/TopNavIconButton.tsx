import { TopNavIconButton } from "@obsidion/web-ds"

export const Search = () => <TopNavIconButton icon="search" ariaLabel="Search" />

export const Filter = () => <TopNavIconButton icon="filter" ariaLabel="Filter" />

export const TrailingCluster = () => (
  <div style={{ display: "flex", gap: 8 }}>
    <TopNavIconButton icon="qr-code" ariaLabel="Show QR" />
    <TopNavIconButton icon="bell" ariaLabel="Notifications" />
    <TopNavIconButton icon="ellipsis" ariaLabel="More" />
  </div>
)
