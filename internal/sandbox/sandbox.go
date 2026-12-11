// Package sandbox confines the running server process on Linux.
//
// It is applied after the listening sockets are open and the data
// directory exists. Mechanisms, in the order they are applied:
//
//  1. privilege drop to an unprivileged user/group (only when started as
//     root and a user is configured): setgroups, setgid, setuid
//  2. RLIMIT_CORE=0 and PR_SET_DUMPABLE=0 (no core dumps, no ptrace attach)
//  3. PR_SET_NO_NEW_PRIVS on every thread
//  4. Landlock: file system access limited to the given read-only and
//     read-write paths; with Landlock ABI >= 4, TCP bind limited to the
//     listening ports and TCP connect forbidden; with ABI >= 6 abstract
//     unix sockets and signals scoped
//  5. dropping all capabilities (effective, permitted, inheritable,
//     ambient, and the bounding set when possible) on every thread
//  6. a seccomp-bpf filter, synchronised to all threads, that makes system
//     calls a web server never needs fail with EPERM (module loading,
//     mount, ptrace, bpf, kexec, namespaces, execve, ...) and kills the
//     process on a foreign system call architecture
//
// Every mechanism can be switched off on its own, and every mechanism
// degrades gracefully: when the kernel lacks it, or the process already
// runs inside a sandbox that forbids it (for example under the arcade
// launcher, whose own seccomp filter rejects capset), a warning is logged
// and the server continues, unless Options.Strict is set.
//
// Go is multi-threaded before main runs, and most of these attributes are
// per thread. The package therefore uses syscall.AllThreadsSyscall (which
// requires CGO_ENABLED=0) for per-thread operations and
// SECCOMP_FILTER_FLAG_TSYNC for seccomp.
package sandbox

import "log/slog"

// Options selects what to apply.
type Options struct {
	// User / Group to switch to when running as root ("" = keep). Names
	// or numeric ids. Group defaults to the user's primary group.
	User, Group string

	NoNewPrivs bool
	Landlock   bool
	Seccomp    bool
	DropCaps   bool

	// ReadOnly and ReadWrite are paths (files or directories) that remain
	// accessible under Landlock. Everything else is denied. Paths that do
	// not exist are skipped.
	ReadOnly  []string
	ReadWrite []string
	// BindPorts are the TCP ports the process may bind (Landlock ABI >= 4;
	// already bound listeners keep working regardless). TCP connect is
	// always denied: the server never opens outgoing connections.
	BindPorts []int

	// Strict turns "mechanism unavailable" warnings into errors.
	Strict bool

	Log *slog.Logger
}

// Report describes what was actually applied.
type Report struct {
	UserSwitched bool
	NoNewPrivs   bool
	LandlockABI  int // 0 = not applied
	CapsDropped  bool
	Seccomp      bool
}
