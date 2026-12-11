# Security and hardening

The server is an internet-facing web service, so it is built to be boring
for an attacker: a small static Go binary with no shell-outs, no database
and no dynamic file paths, wrapped in several independent confinement
layers. Each layer assumes the ones before it have failed.

## Threat model

| Asset | Threat | Mitigation |
|---|---|---|
| Host system | Remote code execution in the server | seccomp (no `execve`, `ptrace`, `mount`, `bpf`, module loading…), Landlock (filesystem and ports), no capabilities, no_new_privs, unprivileged user, systemd sandbox, SELinux/AppArmor |
| Score table | Fake or abusive scores | Same-origin check, JSON-only, body size limit, per-IP token bucket (trusted proxies only), plausibility rules, name sanitizing, top-N cap |
| Players | XSS / clickjacking / data leaks | Strict CSP (`script-src 'self'`, no inline scripts, no eval), escaping of all user text in the client, `frame-ancestors` limited, `Referrer-Policy: no-referrer`, `nosniff`, CORP, Permissions-Policy denying camera, microphone, geolocation, USB and more, HSTS with TLS |
| Availability | Slow clients, floods | Header/read/write/idle timeouts, header and body limits, rate limits, `LimitNOFILE`, `TasksMax`, `MemoryMax` |

## Layers inside the process (`internal/sandbox`)

Applied after the listeners are open and the data directory exists:

1. **Privilege drop** – when started as root with `-user`/`-group`:
   `setgroups`, `setgid`, `setuid` (all threads). Running as root without a
   target user is refused unless `-allow-root`.
2. **`PR_SET_NO_NEW_PRIVS`** – no set-uid or file-capability escalation.
3. **Capabilities** – bounding, ambient, inheritable, permitted and
   effective sets are cleared (the bind capability, if any, was only needed
   before step 1).
4. **Landlock** (best ABI the kernel offers, up to v7): read-only access to
   the static directory and the certificate directories, read-write to the
   data directory, nothing else; on ABI ≥ 4 TCP `bind` is limited to the
   game's own ports and `connect` is denied; abstract Unix socket scoping on ABI ≥ 6 and signal
   scoping on ABI ≥ 7. Go listens with MPTCP by default, which
   Landlock does not mediate on all kernels, so the seccomp filter makes
   MPTCP sockets fail and Go falls back to plain TCP.
5. **seccomp-bpf** – an architecture-checked deny list (amd64, arm64):
   `execve`/`execveat`, `ptrace`, `process_vm_*`, `mount`/`umount2`/
   `pivot_root`/`chroot`, `kexec_*`, module loading, `bpf`,
   `perf_event_open`, `userfaultfd`, `keyctl`/`add_key`/`request_key`,
   `setns`/`unshare`, `swapon`/`swapoff`, `reboot`, clock setting, the
   set-uid family, `personality`, `open_by_handle_at`, SysV IPC, further
   `landlock_*` calls and more return `EPERM`; a foreign architecture is
   killed.

Every layer is switchable (`-landlock=false`, …) and degrades with a warning
when the kernel lacks it or when an outer sandbox (such as the arcade
launcher's) already forbids it; `-sandbox-strict` turns those warnings into
fatal errors. The startup log lists what is active.

## systemd (`deploy/systemd/wolfvandoomstein.service`)

Dedicated user, `NoNewPrivileges`, `ProtectSystem=strict`, `ProtectHome`,
`PrivateTmp`, `PrivateDevices`, `ProtectKernelTunables/Modules/Logs`,
`ProtectControlGroups`, `ProtectClock`, `ProtectHostname`,
`ProtectProc=invisible`, `ProcSubset=pid`, `RestrictNamespaces`,
`RestrictRealtime`, `RestrictSUIDSGID`, `LockPersonality`,
`MemoryDenyWriteExecute`, `RemoveIPC`, `SystemCallArchitectures=native`,
`SystemCallFilter=@system-service` minus privileged and resource calls,
`RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX`, `SocketBindAllow` for
the configured ports only (drop-in written by the installer),
`CapabilityBoundingSet` empty unless a port below 1024 is used, `UMask=0077`,
state and configuration directories managed by systemd, resource limits.
Check the result with `systemd-analyze security wolfvandoomstein.service`.

## Mandatory access control

- **SELinux** (`deploy/selinux`): a type-enforcement module with its own
  domain `wolfvandoomstein_t`, executable, configuration, state, certificate
  and log types, permission to bind only the HTTP port types (or a custom
  port type), read its certificates and write its state. Build and load
  with `deploy/selinux/build.sh` (needs `selinux-policy-devel`); the
  installer does this automatically when SELinux is enforcing.
- **AppArmor** (`deploy/apparmor/usr.local.bin.wolfvandoomstein`): read the
  binary, configuration and certificates, write the state directory, inet
  stream sockets only, no execution of other programs.

## TLS

TLS 1.2 minimum (1.3 selectable) with AEAD cipher suites, HTTP/2, HSTS,
certificate hot reload (SIGHUP, file change detection) and an optional
HTTP→HTTPS redirect listener that also serves ACME HTTP-01 challenges from
a dedicated webroot. Keys should be readable by the service group only;
the certificate scripts set this up.

## Score plausibility

A submitted run is rejected when its score exceeds 250 000 × level ×
difficulty multiplier (0.5 – 3) or 50 million, when its level is outside
1–40, when it claims less than 20 s per completed level, when kills/xp are
out of range, or when `won` is claimed before level 40. Names are trimmed,
stripped of control, bidirectional-override and private-use characters,
collapsed and cut to the configured length.

## Reporting

Please report security problems privately to the repository owner rather
than in a public issue.
