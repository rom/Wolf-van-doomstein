//go:build linux

package sandbox

import (
	"errors"
	"io"
	"log/slog"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"testing"
)

// The sandbox is irreversible, so it is exercised in a child process: the
// test binary re-executes itself with SANDBOX_CHILD set.
func TestMain(m *testing.M) {
	if os.Getenv("SANDBOX_CHILD") != "" {
		os.Exit(child())
	}
	os.Exit(m.Run())
}

func child() int {
	allowed := os.Getenv("SANDBOX_ALLOWED")
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return 10
	}
	defer ln.Close()
	port := ln.Addr().(*net.TCPAddr).Port
	// a free port that is not in BindPorts
	other, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return 10
	}
	otherAddr := other.Addr().String()
	other.Close()
	rep, err := Apply(Options{
		NoNewPrivs: true, Landlock: true, Seccomp: true, DropCaps: true,
		ReadWrite: []string{allowed}, BindPorts: []int{port},
		Strict: os.Getenv("SANDBOX_STRICT") != "",
		Log:    slog.New(slog.NewTextHandler(io.Discard, nil)),
	})
	if errors.Is(err, errCgo) {
		return 77
	}
	if err != nil {
		return 11
	}
	if !rep.NoNewPrivs {
		// built with cgo or an exotic kernel: nothing more to check
		return 77
	}
	// allowed directory: create, rename and remove must work (scores.json
	// is written that way)
	tmp := filepath.Join(allowed, "tmp")
	if err := os.WriteFile(tmp, []byte("x"), 0o600); err != nil {
		return 12
	}
	if err := os.Rename(tmp, filepath.Join(allowed, "ok")); err != nil {
		return 12
	}
	if rep.LandlockABI > 0 {
		// everything else is hidden
		if _, err := os.ReadFile("/etc/hostname"); err == nil {
			return 13
		}
		if rep.LandlockABI >= 4 && rep.Seccomp {
			// (Landlock does not cover MPTCP sockets; the seccomp filter
			// forces plain TCP.)
			// no outgoing connections, no other ports
			if c, err := net.Dial("tcp", ln.Addr().String()); err == nil {
				c.Close()
				return 16
			}
			if l2, err := net.Listen("tcp", otherAddr); err == nil {
				l2.Close()
				return 17
			}
		}
	}
	if rep.Seccomp {
		// execve is blocked
		if err := exec.Command("/bin/true").Run(); err == nil {
			return 14
		}
		if err := syscall.Setuid(0); err == nil && os.Getuid() != 0 {
			return 15
		}
		if err := syscall.Chroot("/"); err == nil {
			return 18
		}
	}
	// Applying the sandbox a second time (as under the arcade launcher,
	// which sandboxes its games before they sandbox themselves) must not
	// fail in non-strict mode.
	if _, err := Apply(Options{NoNewPrivs: true, Landlock: true, Seccomp: true, DropCaps: true,
		ReadWrite: []string{allowed}, Log: slog.New(slog.NewTextHandler(io.Discard, nil))}); err != nil {
		return 19
	}
	return 0
}

func runChild(t *testing.T, extraEnv ...string) {
	t.Helper()
	dir := t.TempDir()
	cmd := exec.Command(os.Args[0], "-test.run=^$")
	cmd.Env = append(append(os.Environ(), "SANDBOX_CHILD=1", "SANDBOX_ALLOWED="+dir), extraEnv...)
	err := cmd.Run()
	code := 0
	if ee, ok := err.(*exec.ExitError); ok {
		code = ee.ExitCode()
	} else if err != nil {
		t.Fatal(err)
	}
	switch code {
	case 0:
	case 77:
		t.Skip("test binary built with cgo; run with CGO_ENABLED=0")
	default:
		t.Fatalf("sandbox child failed with code %d", code)
	}
	if _, err := os.Stat(filepath.Join(dir, "ok")); err != nil {
		t.Fatal("child could not write to the allowed directory")
	}
}

func TestSandboxInChild(t *testing.T) { runChild(t) }

func TestFilterShape(t *testing.T) {
	f := buildFilter()
	if len(f) < 10 || len(f) > 4096 {
		t.Fatalf("filter length %d", len(f))
	}
	if f[len(f)-1].K != 0x7fff0000 {
		t.Fatal("last instruction must allow")
	}
}
