#!/bin/bash
# Test grumpkin batch_mul with 3 points
# Points: 3 × 64 bytes = 192 bytes (dummy data)
POINTS=$(printf '%0192s' | tr ' ' '0' | base64)
# Scalar: 32 bytes (dummy data)  
SCALAR=$(printf '%064s' | tr ' ' '0' | base64)
# NumPoints: 3 as big-endian UInt32 (0x00000003)
NUMPOINTS=$(printf '\x00\x00\x00\x03' | base64)

echo "{\"functionName\":\"ecc_grumpkin_batch_mul\",\"args\":[\"$POINTS\",\"$SCALAR\",\"$NUMPOINTS\"]}" | swift run bb-cli-tester
