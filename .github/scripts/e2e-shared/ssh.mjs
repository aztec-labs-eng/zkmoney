import { publicKey } from "./protocol.mjs"

export function authorizedKey(key, ports) {
  return (
    [
      "restrict",
      "port-forwarding",
      'command="/bin/false"',
      ...ports.map((port) => `permitopen="127.0.0.1:${port}"`),
    ].join(",") + ` ${publicKey(key)}\n`
  )
}

export function sshdConfig({ state, address, user, keyReader, ports }) {
  if (![state, keyReader].every((v) => /^[a-zA-Z0-9_./-]+$/.test(v)))
    throw new Error("Unsafe SSH configuration path/user")
  return `ListenAddress ${address}
Port 2222
AddressFamily inet
HostKey ${state}/host-key
PidFile ${state}/sshd.pid
AllowUsers ${user}
AuthorizedKeysFile none
AuthorizedKeysCommand /usr/bin/cat ${state}/authorized_keys
AuthorizedKeysCommandUser ${keyReader}
AuthenticationMethods publickey
PubkeyAuthentication yes
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
UsePAM yes
AllowTcpForwarding local
AllowStreamLocalForwarding no
PermitOpen ${ports.map((port) => `127.0.0.1:${port}`).join(" ")}
PermitListen none
AllowAgentForwarding no
X11Forwarding no
PermitTunnel no
PermitTTY no
PermitUserRC no
MaxSessions 0
ForceCommand /bin/false
LoginGraceTime 15
ClientAliveInterval 10
ClientAliveCountMax 2
LogLevel VERBOSE
`
}

export function sshArgs(descriptor, state, key = "client-key") {
  return [
    "-F",
    "/dev/null",
    "-p",
    String(descriptor.sshPort),
    "-i",
    `${state}/${key}`,
    "-o",
    "IdentitiesOnly=yes",
    "-o",
    "IdentityAgent=none",
    "-o",
    "BatchMode=yes",
    "-o",
    "StrictHostKeyChecking=yes",
    "-o",
    `UserKnownHostsFile=${state}/known_hosts`,
    "-o",
    "GlobalKnownHostsFile=/dev/null",
    "-o",
    "ConnectTimeout=5",
    "-o",
    "ConnectionAttempts=1",
    "-o",
    "ExitOnForwardFailure=yes",
    "-o",
    "ServerAliveInterval=5",
    "-o",
    "ServerAliveCountMax=2",
    `${descriptor.user}@${descriptor.address}`,
  ]
}
