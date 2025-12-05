//
//  SecureEnclaveP256Module.m
//  react-native-p256
//
//  Objective-C bridge for SecureEnclaveP256Module
//

#import <Foundation/Foundation.h>
#import <React/RCTBridgeModule.h>

@interface RCT_EXTERN_MODULE(SecureEnclaveP256Module, NSObject)

// fetchPublicKey
RCT_EXTERN_METHOD(fetchPublicKey
                  :(NSString *)accountName
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

// createKeyPair
RCT_EXTERN_METHOD(createKeyPair
                  :(NSString *)accountName
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

// deleteKeyPair
RCT_EXTERN_METHOD(deleteKeyPair
                  :(NSString *)accountName
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

// sign
RCT_EXTERN_METHOD(sign
                  :(NSString *)accountName
                  hexMessage:(NSString *)hexMessage
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

// hasKey
RCT_EXTERN_METHOD(hasKey
                  :(NSString *)accountName
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

+ (BOOL)requiresMainQueueSetup {
    return NO;
}

@end

