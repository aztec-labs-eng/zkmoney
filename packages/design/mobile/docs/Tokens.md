---
category: Foundations
---

The design system's values, in `tokens.ts`. `palettes` holds each theme's `color`, `gradient`,
`tone`, `callout`, `badge`, `stops` and `shadow`: `@obsidion/design-core`'s dark and light themes,
under the names the app uses. `space`, `radius`, `opacity`, `size`, `layer`, `layout`, `skeleton`,
`motion`, `easing`, `font` and `type` are the same in both themes.

The app follows the phone's appearance, so a component takes its colors from the palette of the
theme the phone shows. `usePalette()` returns that palette. `themedStyles` builds a component's
style sheet once for each theme and returns a hook that gives the sheet in use:

```tsx
const useStyles = themedStyles(({ color }) => ({ card: { backgroundColor: color.tile } }))

export function Card() {
  const styles = useStyles()
  return <View style={styles.card} />
}
```

Screens take every color, font, spacing, radius, size and layer from here. When a screen needs a
value the tokens lack, add the token, named by what it styles, rather than writing the value in the
screen.
