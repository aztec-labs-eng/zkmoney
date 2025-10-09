# 🚀 Quick Start After Migration

## Installation & Running

```bash
# 1. Install dependencies (removes NativeWind, adds @expo/vector-icons)
cd packages/mobile/wallet-mobile
pnpm install

# 2. Start the development server
pnpm dev

# 3. In another terminal, run on iOS
pnpm ios
```

## What Changed?

### ❌ Removed

- NativeWind
- Tailwind CSS
- All `className` props

### ✅ Added

- `src/theme/` - Complete theme system
- `src/components/ui/` - Reusable Button, Card, Icon components
- StyleSheet-based styling throughout
- @expo/vector-icons for proper icons

## Theme System Quick Reference

### Colors

```typescript
import { colors, getThemeColors } from "../theme"

// Brand color
colors.primary // #6436b4

// Theme-aware
const themeColors = getThemeColors(isDarkMode)
themeColors.background
themeColors.card
themeColors.text
```

### Spacing

```typescript
import { spacing, layout } from "../theme"

padding: spacing.lg // 16
margin: spacing["2xl"] // 24
height: layout.headerHeight // 64
```

### Typography

```typescript
import { fontSize, fontWeight, textStyles } from "../theme"

fontSize.xl              // 20
fontWeight.bold          // "700"
...textStyles.h2         // Complete text style preset
```

### Shadows (iOS)

```typescript
import { shadows } from "../theme"

...shadows.lg  // Beautiful iOS shadow
```

## Component Usage Examples

### Button

```typescript
import { Button } from "./ui"

;<Button
  variant="primary" // primary | secondary | outline | ghost | danger
  size="md" // sm | md | lg
  onPress={handlePress}
  disabled={false}
  loading={false}
  isDarkMode={isDarkMode}
>
  Click Me
</Button>
```

### Card

```typescript
import { Card } from "./ui"

;<Card isDarkMode={isDarkMode} padding="xl" shadow="lg">
  {/* Your content */}
</Card>
```

### Icon

```typescript
import { Icon, icons } from "./ui"

<Icon {...icons.home} size={24} color={colors.primary} />
<Icon name="settings" library="ionicons" size={20} color="#000" />
```

## Styling Pattern

```typescript
import { StyleSheet } from "react-native"
import { colors, spacing, fontSize } from "../theme"

const styles = StyleSheet.create({
  container: {
    padding: spacing.lg,
    backgroundColor: colors.light.card,
  },
  containerDark: {
    backgroundColor: colors.dark.card,
  },
  title: {
    fontSize: fontSize.xl,
    fontWeight: "bold",
  },
})

// In component
<View style={[styles.container, isDarkMode && styles.containerDark]}>
  <Text style={styles.title}>Hello</Text>
</View>
```

## Troubleshooting

### "Cannot find module '@expo/vector-icons'"

```bash
pnpm install
```

### Metro bundler cache issues

```bash
pnpm dev  # This runs with --clear flag
```

### Still seeing className errors

```bash
# Make sure you're not in a cached state
rm -rf node_modules
pnpm install
pnpm dev
```

## File Locations

```
src/
├── theme/           ← All theme constants
│   └── index.ts     ← Import theme from here
├── components/
│   ├── ui/          ← Reusable components (Button, Card, Icon)
│   ├── layout/      ← Layout components (Header, NavBar, Footer)
│   ├── Home.tsx     ← Home screen
│   └── MainPage.tsx ← Main container
```

## Need Help?

Check `MIGRATION_COMPLETE.md` for full migration details and customization guide.

---

**Everything is ready to run!** Just `pnpm install` and `pnpm ios` 🎉
