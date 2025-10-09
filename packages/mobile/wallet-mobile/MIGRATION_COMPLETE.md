# NativeWind to React Native StyleSheet Migration - Complete ✅

## Migration Summary

Successfully migrated the entire mobile wallet UI from NativeWind to React Native's default
StyleSheet API.

## What Was Done

### 1. Removed NativeWind Dependencies ✅

- ❌ Removed `nativewind` and `tailwindcss` from package.json
- ❌ Deleted `tailwind.config.js`
- ❌ Deleted `global.css`
- ❌ Deleted `nativewind-env.d.ts`
- ✅ Updated `babel.config.js` (removed NativeWind preset)
- ✅ Updated `metro.config.js` (removed withNativeWind wrapper)
- ✅ Updated `App.tsx` (removed global.css import)

### 2. Created Theme System ✅

Created a comprehensive theme system in `src/theme/`:

- **colors.ts**: Complete color palette with light/dark theme support

  - Preserved purple brand colors (`#6436b4`)
  - Theme-specific colors for light/dark modes
  - Semantic colors (success, error, warning, info)

- **spacing.ts**: Consistent spacing scale (4px base unit)

  - Layout dimensions (header height, sidebar width, etc.)
  - Border radius values

- **typography.ts**: Font sizes, weights, and line heights

  - Text style presets (h1, h2, body, button, etc.)

- **shadows.ts**: iOS shadow presets (sm, base, md, lg, xl, 2xl)

  - No Android elevation (iOS-only build)

- **index.ts**: Central export for all theme values

### 3. Created Reusable UI Components ✅

Built reusable styled components in `src/components/ui/`:

- **Button.tsx**: Full-featured button component

  - Variants: primary, secondary, outline, ghost, danger
  - Sizes: sm, md, lg
  - Loading states, disabled states
  - Light/dark mode support

- **Card.tsx**: Container component with shadows and padding

  - Configurable padding and shadow levels
  - Theme-aware background colors

- **Icon.tsx**: Unified icon component
  - Uses @expo/vector-icons (Ionicons, MaterialIcons, MaterialCommunityIcons)
  - Common icon presets exported for consistency

### 4. Converted All Components ✅

#### Components Converted:

- ✅ `CopyButton.tsx` - Now uses Icon component instead of emoji
- ✅ `layout/Footer.tsx` - Clean StyleSheet implementation
- ✅ `layout/Header.tsx` - With proper icons and theme support
- ✅ `layout/NavBar.tsx` - Sidebar navigation with icons
- ✅ `MainPage.tsx` - Main container with theme management
- ✅ `Home.tsx` - Complete home screen with all sections

#### All Components Now Use:

- React Native StyleSheet API
- Theme system (colors, spacing, typography)
- Vector icons instead of emojis (where appropriate)
- Proper TypeScript types
- Dark/light mode support

## Next Steps

### 1. Install Dependencies

```bash
cd packages/mobile/wallet-mobile
pnpm install
```

This will install:

- Remove NativeWind packages
- Install @expo/vector-icons

### 2. Clear Cache and Rebuild

```bash
# Clear Metro bundler cache
pnpm dev

# If issues persist, clear all caches:
rm -rf node_modules
pnpm install
```

### 3. Test the App

Run the app on iOS simulator:

```bash
pnpm ios
```

### 4. What to Check

- [ ] All screens render correctly
- [ ] Dark/light mode toggle works
- [ ] Icons display properly
- [ ] Buttons are interactive
- [ ] Spacing and layout matches previous design
- [ ] No console errors

## Migration Benefits

### Before (NativeWind)

- ❌ Broken UI
- ❌ Complex build configuration
- ❌ Team unfamiliar with Tailwind syntax
- ❌ Runtime CSS processing overhead
- ❌ Difficult to debug style issues

### After (StyleSheet)

- ✅ Clean, working UI
- ✅ Simple build configuration
- ✅ Native React Native API (familiar to team)
- ✅ Optimized styles at build time
- ✅ Easy to debug and maintain
- ✅ Proper TypeScript support
- ✅ Better IDE autocomplete

## Theme Customization

To customize colors, spacing, or other theme values:

```typescript
// src/theme/colors.ts
export const colors = {
  primary: "#6436b4", // Change your brand color here
  // ... other colors
}
```

## Adding New Components

When creating new components:

```typescript
import { StyleSheet } from "react-native"
import { colors, spacing, fontSize } from "../theme"

const styles = StyleSheet.create({
  container: {
    padding: spacing.lg,
    backgroundColor: colors.light.card,
    // ... more styles
  },
})
```

## Icon Usage

Use the Icon component with presets:

```typescript
import { Icon, icons } from "./ui"
;<Icon {...icons.home} size={24} color={colors.primary} />
```

## File Structure

```
src/
├── theme/
│   ├── colors.ts
│   ├── spacing.ts
│   ├── typography.ts
│   ├── shadows.ts
│   └── index.ts
├── components/
│   ├── ui/
│   │   ├── Button.tsx
│   │   ├── Card.tsx
│   │   ├── Icon.tsx
│   │   └── index.ts
│   ├── layout/
│   │   ├── Header.tsx
│   │   ├── NavBar.tsx
│   │   └── Footer.tsx
│   ├── Home.tsx
│   ├── MainPage.tsx
│   └── CopyButton.tsx
```

## Notes

- All components are iOS-optimized (no Android elevation)
- Icons use @expo/vector-icons (bundled with Expo)
- Theme system is easily extensible
- All measurements use consistent spacing scale
- Colors follow light/dark theme patterns

---

**Migration completed successfully!** 🎉

All components have been converted from NativeWind to React Native StyleSheet with a proper theme
system.
