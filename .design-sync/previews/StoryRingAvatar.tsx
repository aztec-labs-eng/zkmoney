import { StoryRingAvatar } from "@obsidion/web-ds"

export const UnviewedGold = () => <StoryRingAvatar name="@cyphergirl" />

export const HomeTopBar = () => <StoryRingAvatar name="@archie" unviewedRingColor="#A000FF" showNotificationDot />

export const Viewed = () => <StoryRingAvatar name="@honktheg00se" hasUnviewedStory={false} />

export const Large = () => <StoryRingAvatar name="@dana" size={64} ringWidth={3} ringGap={3} />
