#import "NoircAbiNative.h"

@implementation NoircAbiNative

RCT_EXPORT_MODULE()

+ (BOOL)requiresMainQueueSetup {
  return NO;
}

@end

