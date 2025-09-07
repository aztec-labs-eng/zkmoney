# Platform-Specific Assets

This directory now supports both **web** and **React Native** platforms using automatic build-time
resolution.

## How It Works

- **Web builds** (Vite): Uses `index.ts` - assets are imported as URL strings
- **React Native builds** (Metro): Uses `index.native.ts` - assets use `require()` statements

## File Structure

```
assets/
├── index.ts          # Web version (ES6 imports)
├── index.native.ts   # React Native version (require statements)
├── obsidionLogos/
│   ├── index.ts          # Web version
│   └── index.native.ts   # React Native version
└── *.png, *.svg, *.jpg   # Asset files
```

## Usage

Your existing code works unchanged on both platforms:

```typescript
import { ethLogo, aztecLogoDark } from '@obsidion/front-core/assets'

// Web: ethLogo = "/assets/eth-abc123.png" (URL string)
// RN:  ethLogo = require("./eth.png") result (ImageSourcePropType)

// Usage in components:
<img src={ethLogo} />          // Web
<Image source={ethLogo} />     // React Native
```

## Adding New Assets

1. Add the asset file (e.g., `newlogo.png`)
2. Add import to `index.ts`: `import newLogo from "./newlogo.png"`
3. Add require to `index.native.ts`: `export const newLogo = require("./newlogo.png")`
4. Add to exports in both files

## When You Add React Native

Configure Metro bundler in your React Native project:

```javascript
// metro.config.js
module.exports = {
  resolver: {
    platforms: ["native", "ios", "android", "web"],
  },
}
```

Metro will automatically use `*.native.ts` files when building for React Native.

## Benefits

- ✅ **Zero code changes** needed in existing components
- ✅ **Build-time resolution** - no runtime overhead
- ✅ **Platform-optimized** asset loading
- ✅ **Type-safe** - same TypeScript interfaces
- ✅ **Maintainable** - clear separation of concerns
