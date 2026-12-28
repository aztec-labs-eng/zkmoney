---
category: Navigation
---

The bottom pill tab bar: a 63px glass capsule with a liquid-glass indicator that slides to the
active tab. Pass `tabs` as `{name, label, icon}` (the wallet uses home / coins / payments-arrows /
send / tray-withdraw for its five tabs) plus `activeTab` and `onTabChange`. The indicator hides when
no tab matches `activeTab`. A tab can take a `badge`, a small mark over the icon's top-right corner
such as a "New" `ComingSoonPill`, read after the label. Pressing and dragging along the bar calls
`onTabChange` for each tab the pointer enters, passing `{ replace: true }` after the first switch so
a router keeps one history entry per drag. The drag follows only the first finger, ends once the
pointer leaves the bar or something covers it, and its release does not also count as a tap. Each
change of tab buzzes: through `navigator.vibrate` on Android, and on iOS Safari, which has no
Vibration API, through an invisible native switch over each tab. On iOS a drag buzzes only after the
finger has been down 200ms. Return `false` from `onTabChange` when the tab stays as it is, such as
when a sheet opens instead, so the bar does not buzz; a press on the active tab, a keyboard press
and reduced motion stay silent too. `gap` (default 16px) sets the space between tabs; narrow the gap
for five tabs on a phone. The active tab's text takes the theme's ink, white in the dark theme;
inactive tabs are muted.

Set `docked` for the phone bar docked to the bottom edge (Figma 3263:2289): a flat 75px bar across
the full width with a card tint over the canvas and a hairline top edge, five 20px icons over 12px
labels, and no glass or lens, so only the active tab's ink marks it. The drag, haptics and keyboard
behave as in the floating bar. Pass `gap={0}`; tabs share the width equally, so four tabs simply
widen. The host adds the bottom safe area to the bar's own padding so its background runs into it.

Use `TabBarShell` when placing it at the bottom of a full screen; it adds the dark halo glow and
edge padding.
