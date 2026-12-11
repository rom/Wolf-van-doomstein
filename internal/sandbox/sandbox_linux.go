//go:build linux

package sandbox

import (
	"errors"
	"fmt"
	"log/slog"
	"os"
	"os/user"
	"path/filepath"
	"strconv"
	"syscall"
	"unsafe"

	"golang.org/x/sys/unix"
)

// errCgo is returned when the binary was built with cgo: per-thread
// security attributes then cannot be applied to all threads.
var errCgo = errors.New("this binary was built with cgo; rebuild with CGO_ENABLED=0 to use this mechanism")

// Apply confines the process according to opts. Only a failed user switch
// (and, with opts.Strict, any unavailable mechanism) is an error; anything
// else is logged as a warning and skipped.
func Apply(opts Options) (Report, error) {
	var rep Report
	log := opts.Log
	if log == nil {
		log = slog.Default()
	}
	soft := func(what string, err error) error {
		if opts.Strict {
			return fmt.Errorf("%s: %w", what, err)
		}
		log.Warn("sandbox: mechanism not applied", "mechanism", what, "err", err)
		return nil
	}

	// Resolve paths before dropping privileges (lookups may need files that
	// become inaccessible later).
	ro := resolvePaths(opts.ReadOnly, log)
	rw := resolvePaths(opts.ReadWrite, log)

	// The Landlock ruleset is built while the process may still be root:
	// building it opens every path.
	var rs *ruleset
	if opts.Landlock {
		var err error
		if rs, err = prepareLandlock(rules{ro: ro, rw: rw, bind: opts.BindPorts}); err != nil {
			if err := soft("landlock", err); err != nil {
				return rep, err
			}
		}
	}

	if opts.User != "" && os.Geteuid() == 0 {
		if err := SwitchUser(opts.User, opts.Group); err != nil {
			if rs != nil {
				rs.close()
			}
			return rep, fmt.Errorf("switching to user %q: %w", opts.User, err)
		}
		rep.UserSwitched = true
	} else if opts.User != "" {
		log.Debug("sandbox: not running as root, user switch skipped", "user", opts.User)
	}

	_ = unix.Setrlimit(unix.RLIMIT_CORE, &unix.Rlimit{Cur: 0, Max: 0})
	// PR_SET_DUMPABLE is process wide (mm attribute).
	_ = unix.Prctl(unix.PR_SET_DUMPABLE, 0, 0, 0, 0)

	if opts.NoNewPrivs || opts.Landlock || opts.Seccomp {
		if err := setNoNewPrivs(); err != nil {
			if err := soft("no-new-privs", err); err != nil {
				return rep, err
			}
		} else {
			rep.NoNewPrivs = true
		}
	}

	if rs != nil {
		abi, err := rs.enforce(log)
		if err != nil {
			if err := soft("landlock", err); err != nil {
				return rep, err
			}
		} else {
			rep.LandlockABI = abi
		}
	}

	if opts.DropCaps {
		if err := dropCapabilities(); err != nil {
			if err := soft("drop-capabilities", err); err != nil {
				return rep, err
			}
		} else {
			rep.CapsDropped = true
		}
	}

	if opts.Seccomp {
		if !rep.NoNewPrivs && !hasCapSysAdmin() {
			// Without no_new_privs the kernel only accepts a filter from
			// a CAP_SYS_ADMIN process.
			if err := soft("seccomp", errors.New("requires no-new-privs")); err != nil {
				return rep, err
			}
		} else if err := applySeccomp(); err != nil {
			if err := soft("seccomp", err); err != nil {
				return rep, err
			}
		} else {
			rep.Seccomp = true
		}
	}
	return rep, nil
}

func setNoNewPrivs() error {
	// Already set (e.g. by systemd's NoNewPrivileges or a parent sandbox):
	// the flag is inherited by every thread and cannot be cleared.
	if r, err := unix.PrctlRetInt(unix.PR_GET_NO_NEW_PRIVS, 0, 0, 0, 0); err == nil && r == 1 {
		return nil
	}
	if _, _, e := syscall.AllThreadsSyscall6(unix.SYS_PRCTL, unix.PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0, 0); e != 0 {
		if e == syscall.ENOTSUP {
			return errCgo
		}
		return fmt.Errorf("prctl(PR_SET_NO_NEW_PRIVS): %w", e)
	}
	return nil
}

// resolvePaths returns cleaned absolute paths, adding symlink targets so that
// Landlock (which checks the resolved path) also covers them.
func resolvePaths(in []string, log *slog.Logger) []string {
	seen := map[string]bool{}
	var out []string
	add := func(p string) {
		if p != "" && !seen[p] {
			seen[p] = true
			out = append(out, p)
		}
	}
	for _, p := range in {
		if p == "" {
			continue
		}
		abs, err := filepath.Abs(p)
		if err != nil {
			continue
		}
		if _, err := os.Stat(abs); err != nil {
			log.Debug("sandbox: path skipped", "path", abs, "err", err)
			continue
		}
		add(abs)
		if r, err := filepath.EvalSymlinks(abs); err == nil && r != abs {
			add(r)
		}
	}
	return out
}

// LookupIDs resolves a user (and optional group) name or numeric id.
func LookupIDs(name, group string) (uid, gid int, err error) {
	u, err := user.Lookup(name)
	if err != nil {
		if _, nerr := strconv.Atoi(name); nerr != nil {
			return 0, 0, err
		}
		if u, err = user.LookupId(name); err != nil {
			return 0, 0, err
		}
	}
	if uid, err = strconv.Atoi(u.Uid); err != nil {
		return 0, 0, err
	}
	if gid, err = strconv.Atoi(u.Gid); err != nil {
		return 0, 0, err
	}
	if group != "" {
		g, err := user.LookupGroup(group)
		if err != nil {
			if _, nerr := strconv.Atoi(group); nerr != nil {
				return 0, 0, err
			}
			if g, err = user.LookupGroupId(group); err != nil {
				return 0, 0, err
			}
		}
		if gid, err = strconv.Atoi(g.Gid); err != nil {
			return 0, 0, err
		}
	}
	return uid, gid, nil
}

// SwitchUser changes the real, effective and saved user and group ids of
// every thread and clears the supplementary groups.
func SwitchUser(name, group string) error {
	uid, gid, err := LookupIDs(name, group)
	if err != nil {
		return err
	}
	if uid == 0 {
		return errors.New("refusing to 'switch' to uid 0")
	}
	// Since Go 1.16 these apply to all threads.
	if err := syscall.Setgroups([]int{}); err != nil {
		return fmt.Errorf("setgroups: %w", err)
	}
	if err := syscall.Setgid(gid); err != nil {
		return fmt.Errorf("setgid: %w", err)
	}
	if err := syscall.Setuid(uid); err != nil {
		return fmt.Errorf("setuid: %w", err)
	}
	if os.Getuid() != uid || os.Geteuid() != uid || os.Getgid() != gid {
		return errors.New("id change did not take effect")
	}
	if err := syscall.Setuid(0); err == nil {
		return errors.New("regained root after switching user")
	}
	return nil
}

func capget() ([2]unix.CapUserData, error) {
	hdr := unix.CapUserHeader{Version: unix.LINUX_CAPABILITY_VERSION_3}
	var data [2]unix.CapUserData
	err := unix.Capget(&hdr, &data[0])
	return data, err
}

func hasCapSysAdmin() bool {
	d, err := capget()
	return err == nil && d[unix.CAP_SYS_ADMIN/32].Effective&(1<<(unix.CAP_SYS_ADMIN%32)) != 0
}

func dropCapabilities() error {
	// Ambient capabilities first (needs no privilege).
	_, _, _ = syscall.AllThreadsSyscall6(unix.SYS_PRCTL, unix.PR_CAP_AMBIENT, unix.PR_CAP_AMBIENT_CLEAR_ALL, 0, 0, 0, 0)
	// Bounding set: requires CAP_SETPCAP; stop at the first error.
	for c := 0; c <= 63; c++ {
		if r, _ := capbsetRead(c); r < 0 {
			break // past the last capability the kernel knows
		}
		if _, _, e := syscall.AllThreadsSyscall(unix.SYS_PRCTL, unix.PR_CAPBSET_DROP, uintptr(c), 0); e != 0 {
			break
		}
	}
	// Nothing left to drop (the usual case for an unprivileged process, or
	// under the arcade launcher, whose seccomp filter rejects capset).
	if d, err := capget(); err == nil {
		empty := true
		for _, x := range d {
			if x.Effective|x.Permitted|x.Inheritable != 0 {
				empty = false
			}
		}
		if empty {
			return nil
		}
	}
	hdr := unix.CapUserHeader{Version: unix.LINUX_CAPABILITY_VERSION_3}
	var data [2]unix.CapUserData
	if _, _, e := syscall.AllThreadsSyscall(unix.SYS_CAPSET, uintptr(unsafe.Pointer(&hdr)), uintptr(unsafe.Pointer(&data[0])), 0); e != 0 {
		if e == syscall.ENOTSUP {
			return errCgo
		}
		return fmt.Errorf("capset: %w", e)
	}
	return nil
}

func capbsetRead(c int) (int, error) {
	r, _, e := unix.Syscall6(unix.SYS_PRCTL, unix.PR_CAPBSET_READ, uintptr(c), 0, 0, 0, 0)
	if e != 0 {
		return -1, e
	}
	return int(r), nil
}
