---
category: Navigation
---
The bottom pill tab bar: a 63px glass capsule with a liquid-glass indicator that slides to the active tab. Pass `tabs` as `{name, label, icon}` (the app uses home / payments-arrows / history-clock / person for its four tabs) plus `activeTab` and `onTabChange`. The indicator hides when no tab matches `activeTab`. Pressing and dragging along the bar calls `onTabChange` for each tab the pointer enters, passing `{ replace: true }` after the first switch so a router keeps one history entry per drag. The drag follows only the first finger, ends once the pointer leaves the bar or something covers it, and its release does not also count as a tap. `gap` (default 16px) sets the space between tabs; narrow the gap for five tabs on a phone. Active tab text is white; inactive tabs are muted lavender.

Use `TabBarShell` when placing it at the bottom of a full screen; it adds the dark halo glow and edge padding.
