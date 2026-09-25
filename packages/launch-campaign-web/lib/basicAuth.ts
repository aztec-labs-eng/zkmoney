// The invite host's basic-auth curtain lives in its CloudFront function
// (iac/launch-campaign/function/viewer-request.js.tftpl); these are the names its test checks the
// template against.

export const BASIC_AUTH_CHALLENGE = 'Basic realm="zk.money launch campaign"'

// The one-year remember-login cookie the edge issues (function/viewer-response.js).
export const BASIC_AUTH_COOKIE = "__Host-basic-auth"
