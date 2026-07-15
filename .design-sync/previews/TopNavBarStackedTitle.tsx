import { TopNavBar, TopNavBarStackedTitle, TopNavIconButton } from "@obsidion/web-ds"

export const Standalone = () => <TopNavBarStackedTitle name="@cyphergirl" handle="cyphergirl.zk.money" />

export const InNavBar = () => (
  <div style={{ width: 360 }}>
    <TopNavBar
      titleNode={<TopNavBarStackedTitle name="@archie" handle="archie.zk.money" />}
      leading={<TopNavIconButton icon="arrow-left" ariaLabel="Back" />}
      trailing={<TopNavIconButton icon="ellipsis" ariaLabel="More" />}
    />
  </div>
)
