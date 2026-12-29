# WA2Port iOS Host (Capacitor v2)

Zero-CocoaPods Swift 6 Capacitor host targeting iOS 17.0+.

## Build Steps (macOS + Xcode 16+)

1. Prepare the web bundle from the repository root:
   ```bash
   scripts/dev-env.sh pnpm ios:prepare
   ```
2. Open `packages/host-ios/WA2Port.xcodeproj` in Xcode, or archive via:
   ```bash
   APPLE_TEAM_ID=YOURTEAMID bash scripts/build-ios.sh development
   ```
