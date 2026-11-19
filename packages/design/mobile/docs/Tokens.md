---
category: Foundations
---
The design system's values, in `tokens.ts`: `color`, `gradient`, `tone`, `badge`, `stops`, `shadow`, `space`, `radius`, `opacity`, `size`, `layer`, `layout`, `art`, `skeleton`, `font` and `type`. The colors, gradients, tones, badges, stops, shadows, spacing, radii, fonts and type are `@obsidion/design-core`'s dark theme, under the names the app uses.

Screens take every color, font, spacing, radius, size and layer from here. When a screen needs a value the tokens lack, add the token, named by what it styles, rather than writing the value in the screen.
