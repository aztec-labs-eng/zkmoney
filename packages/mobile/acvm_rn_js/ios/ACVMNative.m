#if __has_include(<React/RCTBridgeModule.h>)
#import <React/RCTBridgeModule.h>
#elif __has_include("RCTBridgeModule.h")
#import "RCTBridgeModule.h"
#else
#import "React/RCTBridgeModule.h"
#endif

@interface RCT_EXTERN_MODULE(ACVMNative, NSObject)

RCT_EXTERN_METHOD(beginExecuteUserCircuit:(NSString *)base64Acir
                  witnessJson:(NSString *)witnessJson
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(resumeExecuteUserCircuit:(NSString *)token
                  responsesJson:(NSString *)responsesJson
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(executeProtocolCircuit:(NSString *)base64Acir
                  witnessJson:(NSString *)witnessJson
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)

+ (BOOL)requiresMainQueueSetup
{
  return NO;
}

@end

// JSI module for zero-copy ArrayBuffer communication
@interface RCT_EXTERN_MODULE(ACVMNativeJSI, NSObject)
RCT_EXTERN_METHOD(install)
@end


