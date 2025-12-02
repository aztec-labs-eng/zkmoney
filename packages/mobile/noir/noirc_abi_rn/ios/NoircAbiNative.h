#import <React/RCTBridgeModule.h>

// C declarations from NoircAbiRN XCFramework
#ifdef __cplusplus
extern "C" {
#endif

char* noirc_abi_serialize_witness(const char* witness_json);
char* noirc_abi_decode_error(const char* abi_json, const char* payload_json);
char* noirc_abi_encode(const char* abi_json, const char* inputs_json);
char* noirc_abi_decode(const char* abi_json, const char* witness_json);
void  noirc_abi_free_cstr(char* s);

#ifdef __cplusplus
}
#endif

@interface NoircAbiNative : NSObject <RCTBridgeModule>
@end

