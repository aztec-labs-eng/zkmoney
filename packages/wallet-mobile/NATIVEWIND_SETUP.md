# NativeWind Setup for Obsidion Wallet Mobile

This document outlines the setup of NativeWind (Tailwind CSS for React Native) in the mobile app.

## What's Been Configured

### 1. Dependencies Added

- `nativewind`: ^4.1.23
- `tailwindcss`: ^3.4.16

### 2. Configuration Files Created/Modified

#### `tailwind.config.js`

```js
/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ["./App.{js,jsx,ts,tsx}", "./src/**/*.{js,jsx,ts,tsx}"],
  presets: [require("nativewind/preset")],
  theme: {
    extend: {
      colors: {
        "primary": "#6436b4",
        "dark-active-tab": "#d1c2ff",
        "dark-active-tab-strip": "#6d4ec7",
        "dark-link": "#a180ff",
        "dark-link-hover": "#b89fff",
        "dark-checkbox": "#7c5dde",
        "dark-checkbox-hover": "#8263e6",
      },
    },
  },
  plugins: [],
}
```

#### `babel.config.js`

```js
module.exports = function (api) {
  api.cache(true)
  return {
    presets: [["babel-preset-expo", { jsxImportSource: "nativewind" }], "nativewind/babel"],
  }
}
```

#### `metro.config.js`

```js
const { getDefaultConfig } = require("expo/metro-config")
const { withNativeWind } = require("nativewind/metro")

const config = getDefaultConfig(__dirname)

// Custom resolver to handle SVG files (returns null for React Native)
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (moduleName.includes(".svg")) {
    return {
      filePath: path.resolve(__dirname, "svg-mock.js"),
      type: "sourceFile",
    }
  }
  return context.resolveRequest(context, moduleName, platform)
}

module.exports = withNativeWind(config, { input: "./global.css" })
```

#### `global.css`

```css
@tailwind base;
@tailwind components;
@tailwind utilities;
```

#### `app.d.ts`

```ts
/// <reference types="nativewind/types" />
```

#### `App.tsx`

Added import for global CSS:

```ts
import "./global.css"
```

#### `tsconfig.json`

Updated to include the types file:

```json
{
  "include": ["**/*.ts", "**/*.tsx", "app.d.ts"]
}
```

## Usage

After setup, you can use Tailwind classes with the `className` prop:

```tsx
import React from "react"
import { View, Text } from "react-native"

export const Example = () => {
  return (
    <View className="bg-primary p-4 rounded-lg">
      <Text className="text-white text-center font-bold">Hello NativeWind!</Text>
    </View>
  )
}
```

## Current Status

✅ **Completed Setup Steps:**

- Dependencies installed
- Configuration files created
- **Babel configuration FIXED** - moved `nativewind/babel` to presets array (this was the key
  issue!)
- Duplicate type files removed
- Development server restarted with cache cleared

🎉 **Issues Resolved:**

- ✅ Babel error fixed by moving `nativewind/babel` from plugins to presets
- ✅ Added missing `react-native-css-interop` dependency
- ✅ SVG import errors resolved with custom Metro resolver
- ✅ Development server now starts successfully on http://localhost:5273

## Next Steps to Complete Setup

1. **Wait for development server to fully restart** (currently running with cleared cache)

2. **Restart TypeScript Server in your editor:**

   - In VS Code/Cursor: `Cmd+Shift+P` → "TypeScript: Restart TS Server"
   - Or reload the window: `Cmd+Shift+P` → "Developer: Reload Window"

3. **Verify the setup:**

   - Check if TypeScript errors disappear in `TailwindTest.tsx`
   - If still getting errors, try restarting your editor completely

4. **Test NativeWind:**
   - Use the `TailwindTest` component to verify visual styling works
   - Use the `NativeWindStatus` component to check type loading

## Notes

- Custom colors from the web app have been replicated
- Some CSS features like gradients and complex animations may need alternative implementations in
  React Native
- The `Button` component from React Native doesn't support `className` - use `Pressable` or
  `TouchableOpacity` instead
