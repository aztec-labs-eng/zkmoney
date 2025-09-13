# iOS Setup for iPhone 16 and iOS 18.6.2

This guide will help you set up the Obsidion Wallet mobile app for development and testing on iPhone
16 running iOS 18.6.2.

## Prerequisites

### 1. Development Environment

- **macOS**: Required for iOS development
- **Xcode**: Latest version (15.0+) with iOS 18.6+ SDK
- **Xcode Command Line Tools**: Installed and up-to-date
- **Node.js**: v18+ recommended
- **pnpm**: Package manager used by this project

### 2. iOS Simulators

The following iPhone 16 simulators are available:

- iPhone 16 (Device ID: `A5850C1C-9AF3-41EA-801E-98F1A2DB7A3C`)
- iPhone 16 Plus (Device ID: `6A6FEF77-C165-4ECE-BF66-A145A3CE62B3`)
- iPhone 16 Pro (Device ID: `8578738E-B65E-4EB5-8B11-B8797CDFD956`)
- iPhone 16 Pro Max (Device ID: `3921B025-202B-4F36-B099-A3459CE9E28A`)

## Configuration

### 1. App Configuration (`app.json`)

The app is configured with:

- **iOS Deployment Target**: 15.0 (compatible with iOS 18.6.2)
- **Bundle Identifier**: `com.obsidion.wallet`
- **New Architecture**: Enabled for React Native
- **Permissions**: Camera, Face ID, and tracking permissions pre-configured

### 2. Build Configuration (`eas.json`)

EAS Build is configured for:

- Development builds with development client
- Internal distribution for testing
- Medium resource class for faster builds

## Development Commands

### Quick Start Commands

```bash
# Run on iPhone 16 simulator (recommended)
pnpm run dev:iphone16

# Run on iPhone 16 Pro simulator
pnpm run ios:iphone16-pro

# Run on any available iOS simulator
pnpm run dev:ios
```

### Individual Build Commands

```bash
# Build dependencies
pnpm run build:foundation
pnpm run build:core
pnpm run build:sdk

# Start development server
pnpm run ios:iphone16
```

## Step-by-Step Setup

### 1. Install Dependencies

```bash
cd packages/wallet-mobile
pnpm install
```

### 2. Build Required Packages

```bash
pnpm run build:foundation
pnpm run build:core
pnpm run build:sdk
```

### 3. Start Development Server

```bash
# For iPhone 16 specifically
pnpm run dev:iphone16

# Or use the general iOS command
pnpm run dev:ios
```

### 4. Open in Simulator

The app will automatically open in the iPhone 16 simulator. If it doesn't:

1. Open Simulator app
2. Choose Device > iPhone 16
3. The Expo development build should appear

## Physical Device Setup

### 1. Install Expo Go

Download Expo Go from the App Store on your iPhone 16.

### 2. Connect to Development Server

1. Ensure your iPhone and Mac are on the same WiFi network
2. Run `pnpm run dev:ios`
3. Scan the QR code with your iPhone camera or Expo Go app

### 3. Development Build (Recommended)

For a more native experience:

```bash
# Install EAS CLI globally
npm install -g eas-cli

# Build development client
eas build --platform ios --profile development

# Install the .ipa file on your device
```

## Troubleshooting

### Common Issues

#### Metro Bundle Issues

```bash
# Clear Metro cache
npx expo start --clear

# Or manually clear
rm -rf node_modules/.cache
```

#### iOS Simulator Not Found

```bash
# List available simulators
xcrun simctl list devices available

# Boot specific simulator
xcrun simctl boot A5850C1C-9AF3-41EA-801E-98F1A2DB7A3C
```

#### Build Failures

```bash
# Clean and rebuild
pnpm run build:foundation
pnpm run build:core
pnpm run build:sdk

# If still failing, clean node_modules
rm -rf node_modules
pnpm install
```

#### Xcode Issues

```bash
# Update Xcode Command Line Tools
sudo xcode-select --install

# Switch to correct Xcode version
sudo xcode-select -s /Applications/Xcode.app/Contents/Developer
```

### Performance Optimization

#### For Development

- Use development builds instead of Expo Go for better performance
- Enable Fast Refresh in Expo DevTools
- Use iOS Simulator on iPhone 16 for optimal testing

#### For Testing

- Test on actual iPhone 16 device when possible
- Use iPhone 16 Pro simulator for testing Pro-specific features
- Test with iOS 18.6.2 specific features

## Environment Variables

The following environment variables are configured in `.env`:

```
EXPO_USE_FAST_RESOLVER=1
EXPO_USE_METRO_WORKSPACE_ROOT=1
EXPO_IOS_SIMULATOR_DEVICE_NAME="iPhone 16"
EXPO_IOS_DEPLOYMENT_TARGET="15.0"
NODE_ENV=development
EXPO_DEV_CLIENT=true
EXPO_NO_TELEMETRY=1
```

## Next Steps

1. **Test Core Features**: Verify wallet creation, transactions, and authentication
2. **Test iOS 18.6.2 Features**: Check compatibility with latest iOS features
3. **Performance Testing**: Monitor app performance on iPhone 16 hardware
4. **Build for Distribution**: Use EAS Build for TestFlight or App Store builds

For more advanced configuration and deployment, refer to the main project README and Expo
documentation.
