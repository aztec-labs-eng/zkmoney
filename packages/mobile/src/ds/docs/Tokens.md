---
category: Foundations
---
The design system's values, in `tokens.ts`: `color`, `gradient`, `stops`, `shadow`, `space`, `radius`, `opacity`, `size`, `layout`, `art`, `font` and `type`. They started as the web wallet's dark phone theme and now belong to the app, so change them here without following the web.

Screens take every color, font, spacing, radius and size from here. When a screen needs a value the tokens lack, add the token, named by what it styles, rather than writing the value in the screen.
