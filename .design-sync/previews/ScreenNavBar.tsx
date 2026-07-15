import { ScreenNavBar, TopNavIconButton } from "@obsidion/web-ds"

export const CenteredBack = () => (
  <div style={{ width: 360 }}>
    <ScreenNavBar title="Send" onLeading={() => {}} />
  </div>
)

export const LeadingCloseWithSubtitle = () => (
  <div style={{ width: 360 }}>
    <ScreenNavBar
      title="New payment"
      subtitle="Choose who to pay"
      leadingIcon="close"
      titleAlignment="leading"
      onLeading={() => {}}
    />
  </div>
)

export const WithTrailingAction = () => (
  <div style={{ width: 360 }}>
    <ScreenNavBar title="@archie" onLeading={() => {}} trailing={<TopNavIconButton icon="ellipsis" ariaLabel="More" />} />
  </div>
)
