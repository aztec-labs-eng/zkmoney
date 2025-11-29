#import "AppDelegate.h"

#import <React/RCTBundleURLProvider.h>
#import <React/RCTLinkingManager.h>
#import <React/RCTBridge+Private.h>

// Import JSI modules to ensure they're registered
@interface BBNativeJSI : NSObject
@end

@interface ACVMNativeJSI : NSObject
@end

@interface NoircAbiNativeJSI : NSObject
@end

@implementation AppDelegate

- (BOOL)application:(UIApplication *)application didFinishLaunchingWithOptions:(NSDictionary *)launchOptions
{
  // NSLog(@"[AppDelegate] 🚀 Application launching...");
  // NSLog(@"[AppDelegate]    Launch options: %@", launchOptions);
  
  self.moduleName = @"main";

  // You can add your custom initial props in the dictionary below.
  // They will be passed down to the ViewController used by React Native.
  self.initialProps = @{};

  // NSLog(@"[AppDelegate] 📦 Calling super didFinishLaunchingWithOptions...");
  BOOL result = [super application:application didFinishLaunchingWithOptions:launchOptions];
  // NSLog(@"[AppDelegate] 📦 Super returned: %@", result ? @"YES" : @"NO");
  
  // // Force load BBNativeJSI class to ensure it's registered
  // NSLog(@"[AppDelegate] 🔍 Checking for BBNativeJSI class...");
  // Class bbClass = NSClassFromString(@"BBNativeJSI");
  // if (bbClass) {
  //   NSLog(@"[AppDelegate] ✅ BBNativeJSI class found: %@", bbClass);
  //   NSLog(@"[AppDelegate]    Class responds to @selector(moduleName): %@", 
  //         [bbClass respondsToSelector:@selector(moduleName)] ? @"YES" : @"NO");
  // } else {
  //   NSLog(@"[AppDelegate] ❌ BBNativeJSI class NOT found!");
  //   NSLog(@"[AppDelegate]    This means the module won't be available to JavaScript");
  // }
  
  // NSLog(@"[AppDelegate] ✅ Application launch complete");
  return result;
}

- (NSURL *)sourceURLForBridge:(RCTBridge *)bridge
{
  return [self bundleURL];
}

- (NSURL *)bundleURL
{
#if DEBUG
  return [[RCTBundleURLProvider sharedSettings] jsBundleURLForBundleRoot:@".expo/.virtual-metro-entry"];
#else
  return [[NSBundle mainBundle] URLForResource:@"main" withExtension:@"jsbundle"];
#endif
}

// Linking API
- (BOOL)application:(UIApplication *)application openURL:(NSURL *)url options:(NSDictionary<UIApplicationOpenURLOptionsKey,id> *)options {
  return [super application:application openURL:url options:options] || [RCTLinkingManager application:application openURL:url options:options];
}

// Universal Links
- (BOOL)application:(UIApplication *)application continueUserActivity:(nonnull NSUserActivity *)userActivity restorationHandler:(nonnull void (^)(NSArray<id<UIUserActivityRestoring>> * _Nullable))restorationHandler {
  BOOL result = [RCTLinkingManager application:application continueUserActivity:userActivity restorationHandler:restorationHandler];
  return [super application:application continueUserActivity:userActivity restorationHandler:restorationHandler] || result;
}

// Explicitly define remote notification delegates to ensure compatibility with some third-party libraries
- (void)application:(UIApplication *)application didRegisterForRemoteNotificationsWithDeviceToken:(NSData *)deviceToken
{
  return [super application:application didRegisterForRemoteNotificationsWithDeviceToken:deviceToken];
}

// Explicitly define remote notification delegates to ensure compatibility with some third-party libraries
- (void)application:(UIApplication *)application didFailToRegisterForRemoteNotificationsWithError:(NSError *)error
{
  return [super application:application didFailToRegisterForRemoteNotificationsWithError:error];
}

// Explicitly define remote notification delegates to ensure compatibility with some third-party libraries
- (void)application:(UIApplication *)application didReceiveRemoteNotification:(NSDictionary *)userInfo fetchCompletionHandler:(void (^)(UIBackgroundFetchResult))completionHandler
{
  return [super application:application didReceiveRemoteNotification:userInfo fetchCompletionHandler:completionHandler];
}

@end
