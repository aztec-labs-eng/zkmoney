# 📱 Expo Go Setup for iPhone 16 & iOS 18.6.2

Your Obsidion Wallet is now configured to use **Expo Go** for quick development and testing on
iPhone 16 with iOS 18.6.2.

## 🎯 What is Expo Go?

**Expo Go** is a free app that allows you to run Expo projects instantly without building or
installing anything locally. Perfect for:

- ✅ Quick prototyping and testing
- ✅ Easy sharing with team members
- ✅ No complex build setup required
- ✅ Works on both simulator and physical devices

## 🚀 Quick Start Commands

### **Recommended: iPhone 16 Simulator**

```bash
cd packages/wallet-mobile
pnpm run ios:iphone16
```

### **Alternative Commands**

```bash
# iPhone 16 Pro Simulator
pnpm run ios:iphone16-pro

# Any iOS simulator
pnpm run ios

# Full build + iPhone 16 (if you made changes to dependencies)
pnpm run dev:iphone16
```

## 📱 Using with Physical iPhone 16

### 1. Install Expo Go

- Download **Expo Go** from the App Store on your iPhone 16
- It's free and works with iOS 18.6.2

### 2. Connect and Run

```bash
# Start the development server
pnpm run ios

# On your iPhone 16:
# - Open Expo Go app
# - Scan the QR code that appears in terminal
# - Or shake device and enter the URL manually
```

### 3. Network Requirements

- Ensure your iPhone 16 and Mac are on the **same WiFi network**
- If having issues, try: `pnpm run ios --tunnel` (uses ngrok)

## 🔧 Configuration Details

### ✅ What's Been Configured

- **Expo Go Mode**: `--go` flag added to all iOS commands
- **No Dev Client**: Removed `expo-dev-client` plugin
- **iOS 18.6.2 Compatible**: Deployment target set to 15.0
- **iPhone 16 Optimized**: Default simulator set to iPhone 16

### ✅ Environment Variables (`.env`)

```bash
EXPO_USE_FAST_RESOLVER=1
EXPO_USE_METRO_WORKSPACE_ROOT=1
EXPO_IOS_SIMULATOR_DEVICE_NAME="iPhone 16"
EXPO_IOS_DEPLOYMENT_TARGET="15.0"
NODE_ENV=development
EXPO_DEV_CLIENT=false  # Using Expo Go instead
EXPO_NO_TELEMETRY=1
```

## 🎮 Development Workflow

### Step 1: Start Development

```bash
pnpm run ios:iphone16
```

### Step 2: Automatic Setup

- Expo Go automatically installs on iPhone 16 simulator
- Your app opens in Expo Go
- Metro bundler starts serving your code

### Step 3: Live Reloading

- Make changes to your code
- Save files
- App automatically reloads in Expo Go
- Shake device for developer menu

## 🔍 Available iPhone 16 Simulators

Your commands will work with these simulators:

- **iPhone 16** ← Default (recommended)
- **iPhone 16 Plus**
- **iPhone 16 Pro** ← Configured
- **iPhone 16 Pro Max**

## ⚡ Performance Tips

### For Faster Development

```bash
# Clear Metro cache if needed
npx expo start --clear

# Use localhost for faster connection
npx expo start --localhost

# Use tunnel if network issues
npx expo start --tunnel
```

### For Better Testing

- Test on **physical iPhone 16** when possible
- Use **iPhone 16 Pro simulator** for Pro features
- Test with **iOS 18.6.2** specific features

## 🚨 Troubleshooting

### Common Issues

#### "Expo Go not found on simulator"

```bash
# The simulator will automatically download Expo Go
# Just wait a moment and it will appear
```

#### "Network connection issues"

```bash
# Try tunnel mode
pnpm run ios --tunnel

# Or check your network
# Ensure Mac and iPhone are on same WiFi
```

#### "Metro bundler issues"

```bash
# Clear cache and restart
npx expo start --clear

# Or reset everything
rm -rf node_modules/.cache
pnpm run ios:iphone16
```

#### "App won't load in Expo Go"

```bash
# Check if builds are up to date
pnpm run build:foundation
pnpm run build:core
pnpm run build:sdk

# Then restart
pnpm run ios:iphone16
```

## 🔄 Switching Back to Dev Client

If you want to switch back to development client later:

1. **Add back to app.json:**

```json
"plugins": ["expo-dev-client"]
```

2. **Remove --go flags from package.json**
3. **Set EXPO_DEV_CLIENT=true in .env**
4. **Run:** `eas build --platform ios --profile development`

## 📊 Expo Go vs Dev Client Comparison

| Feature               | Expo Go ✅       | Dev Client        |
| --------------------- | ---------------- | ----------------- |
| Setup Speed           | ⚡ Instant       | 🐌 Requires build |
| Native Modules        | ❌ Limited       | ✅ Full support   |
| Custom Native Code    | ❌ No            | ✅ Yes            |
| Third-party Libraries | ❌ Expo SDK only | ✅ Any library    |
| Testing Speed         | ⚡ Very fast     | 🐌 Build required |
| Distribution          | ✅ Easy sharing  | ❌ Complex        |

## 🎉 You're Ready!

Your Obsidion Wallet is now configured for **Expo Go** development with iPhone 16 and iOS 18.6.2
support.

### Start developing now:

```bash
pnpm run ios:iphone16
```

The app will open in Expo Go on your iPhone 16 simulator, and you can start coding immediately! 🚀
