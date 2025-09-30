#if __has_include(<React/RCTBridgeModule.h>)
#import <React/RCTBridgeModule.h>
#elif __has_include("RCTBridgeModule.h")
#import "RCTBridgeModule.h"
#else
#import "React/RCTBridgeModule.h"
#endif

@interface RCT_EXTERN_MODULE(BBNative, NSObject)

// Main async function call interface
RCT_EXTERN_METHOD(callNativeFunction:(NSString *)functionName
                  args:(NSArray *)args
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)

// Sync interface for very fast operations (use sparingly)
RCT_EXTERN__BLOCKING_SYNCHRONOUS_METHOD(callNativeFunctionSync:(NSString *)functionName
                                        args:(NSArray *)args)

// Progress callback support for long operations
RCT_EXTERN_METHOD(callNativeFunctionWithProgress:(NSString *)functionName
                  args:(NSArray *)args
                  progressCallback:(RCTResponseSenderBlock)progressCallback
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)

+ (BOOL)requiresMainQueueSetup
{
    return NO;  // Can initialize on background thread
}

@end 