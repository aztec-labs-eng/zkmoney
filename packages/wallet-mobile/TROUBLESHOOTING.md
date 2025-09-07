# Troubleshooting Guide - Obsidion Mobile Wallet

## Common Issues and Solutions

### 1. Asset Resolution Errors

**Error**: `Unable to resolve "./wallet-logo-text-dark@2x.png"`

**Solution**:

- Assets with special characters (`@`, `#`, etc.) in filenames can cause Metro bundler issues
- We've simplified asset references to use basic PNG files
- If issues persist, check `packages/front-core/dist/assets/obsidionLogos/` for available files

### 2. Module Resolution Errors

**Error**: `Unable to resolve "@obsidion/sdk"`

**Solution**:

- Ensure all workspace dependencies are installed: `pnpm install`
- Check that `@obsidion/sdk` is in package.json dependencies
- Verify Metro configuration includes correct workspace paths

### 3. React Native Internal Module Errors

**Error**: `Unable to resolve "../Utilities/Platform"`

**Solutions**:

- Clear Metro cache: `pnpm start --clear`
- Restart development server completely
- Check React Native version compatibility

### 4. Crypto/Polyfill Issues

**Error**: `crypto is not defined` or similar global errors

**Solution**:

- Ensure polyfills are imported first in App.tsx: `import "./src/polyfills"`
- Check that all required dependencies are installed (buffer, process, etc.)
- Verify polyfills are properly configured in `src/polyfills.ts`

### 5. TypeScript Resolution Issues

**Error**: Module resolution or type declaration errors

**Solutions**:

- Update tsconfig.json with correct module resolution
- Ensure all type dependencies are installed
- Check that workspace paths are correctly configured

## Debugging Steps

1. **Check Diagnostics Component**:

   - Look at the DiagnosticsTest component in the app
   - All items should show ✅ green checkmarks

2. **Verify Package Installation**:

   ```bash
   cd packages/wallet-mobile
   pnpm install
   ```

3. **Rebuild Dependencies**:

   ```bash
   cd packages/front-core
   pnpm build
   ```

4. **Clear All Caches**:

   ```bash
   cd packages/wallet-mobile
   pnpm start --clear
   ```

5. **Check Metro Logs**:
   - Look for specific error messages in the terminal
   - Check for failed module resolutions or bundling errors

## Expected Working State

When everything is working correctly, you should see:

- ✅ **Development server starts** without bundling errors
- ✅ **Web app loads** at `http://localhost:8081`
- ✅ **Diagnostics component** shows all green checkmarks
- ✅ **Storage test** can save/load data
- ✅ **Assets test** displays logos correctly

## Getting Help

If issues persist:

1. Check the full error message in the Metro bundler logs
2. Verify all dependencies are correctly installed
3. Ensure workspace structure is intact
4. Try creating a minimal reproduction case

## Quick Reset

If all else fails, try this complete reset:

```bash
# From project root
pnpm install
cd packages/front-core && pnpm build
cd ../wallet-mobile
rm -rf node_modules
pnpm install
pnpm start --clear
```
