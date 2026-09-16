"""Bounded command diagnostics; never include arbitrary CLI output in deployment logs."""
import re


class CommandFailure(RuntimeError):
    def __init__(self, operation, code):
        self.code = code
        super().__init__(f"{operation} failed ({code}); check the matching AWS access, runtime, or Terraform configuration")


AWS_CODES = frozenset({
    "AccessDenied", "AccessDeniedException", "UnauthorizedOperation", "ExpiredToken", "ExpiredTokenException",
    "InvalidClientTokenId", "UnrecognizedClientException", "InvalidSignatureException",
    "ResourceNotFoundException", "ResourceConflictException", "TooManyRequestsException",
    "ThrottlingException", "Throttling", "ValidationException", "ValidationError",
    "InvalidParameterValueException", "ServiceException", "InternalServerException",
    "KMSAccessDeniedException", "KMSInvalidStateException", "InvalidKeyId",
})


def command_failure(operation, stderr):
    match = re.search(r"An error occurred \(([^)]+)\)", stderr)
    if match and match[1] in AWS_CODES:
        return CommandFailure(operation, match[1])
    text = stderr.lower()
    patterns = [
        ("error acquiring the state lock", "terraform-state-locked"),
        ("backend configuration changed", "terraform-backend-changed"),
        ("cannot import non-existent", "terraform-import-resource-missing"),
        ("resource already managed", "terraform-resource-already-managed"),
        ("unable to locate credentials", "aws-credentials-missing"),
        ("could not be found", "aws-profile-or-resource-missing"),
        ("sso session", "aws-sso-session-invalid"),
        ("sso token", "aws-sso-session-invalid"),
        ("could not connect to the endpoint", "aws-endpoint-unreachable"),
        ("connect timeout", "aws-connect-timeout"),
        ("read timeout", "aws-read-timeout"),
        ("ssl validation failed", "aws-tls-validation-failed"),
    ]
    for pattern, code in patterns:
        if pattern in text:
            return CommandFailure(operation, code)
    return CommandFailure(operation, "unclassified-command-error")
