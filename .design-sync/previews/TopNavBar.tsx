import { TopNavBar, TopNavBarStackedTitle, TopNavIconButton } from "@obsidion/web-ds"

export const ActivityTitle = () => (
  <div style={{ width: 360 }}>
    <TopNavBar
      title="Activity"
      leading={<TopNavIconButton icon="search" ariaLabel="Search" />}
      trailing={<TopNavIconButton icon="filter" ariaLabel="Filter" />}
    />
  </div>
)

export const ContactStackedTitle = () => (
  <div style={{ width: 360 }}>
    <TopNavBar
      titleNode={<TopNavBarStackedTitle name="@cyphergirl" handle="cyphergirl.zk.money" />}
      leading={<TopNavIconButton icon="arrow-left" ariaLabel="Back" />}
      trailing={<TopNavIconButton icon="ellipsis" ariaLabel="More" />}
    />
  </div>
)
