---
category: Navigation
---
The bottom pill tab bar: a 63px glass capsule with a liquid-glass indicator that slides to the active tab. Pass `tabs` as `{name, label, icon}` (the app uses home / payments-arrows / history-clock / person for its four tabs) plus `activeTab` and `onTabChange`. The indicator hides when no tab matches `activeTab`. `gap` (default 16px) sets the space between tabs; narrow the gap for five tabs on a phone. Active tab text is white; inactive tabs are muted lavender.

Use `TabBarShell` when placing it at the bottom of a full screen; it adds the dark halo glow and edge padding.
