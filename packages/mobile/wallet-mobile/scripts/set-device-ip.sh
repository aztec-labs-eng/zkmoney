#!/bin/bash
# Detect the Mac's LAN IP and write it to EXPO_PUBLIC_DEV_MACHINE_IP in .env

ENV_FILE="$(cd "$(dirname "$0")/.." && pwd)/.env"

IP=$(ipconfig getifaddr en0 2>/dev/null)

if [ -z "$IP" ]; then
  echo "No active LAN IP found on en0"
  exit 1
fi

if grep -q "^EXPO_PUBLIC_DEV_MACHINE_IP=" "$ENV_FILE"; then
  sed -i '' "s|^EXPO_PUBLIC_DEV_MACHINE_IP=.*|EXPO_PUBLIC_DEV_MACHINE_IP=$IP|" "$ENV_FILE"
else
  echo "EXPO_PUBLIC_DEV_MACHINE_IP=$IP" >> "$ENV_FILE"
fi

echo "Set EXPO_PUBLIC_DEV_MACHINE_IP=$IP in .env"
