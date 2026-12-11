// Command wolfvandoomstein is the server of Wolf van Doomstein, a browser
// first person shooter: it serves the embedded client, the configuration
// API and persistent high score tables, and confines itself with the
// Linux sandbox mechanisms available (Landlock, seccomp, no_new_privs,
// capability drop, privilege drop).
//
// Run with -h for the complete list of options.
package main

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io/fs"
	"log/slog"
	"net"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"github.com/rom/Wolf-van-doomstein/internal/config"
	"github.com/rom/Wolf-van-doomstein/internal/sandbox"
	"github.com/rom/Wolf-van-doomstein/internal/scores"
	"github.com/rom/Wolf-van-doomstein/internal/server"
	"github.com/rom/Wolf-van-doomstein/web"
)

// version is set at build time with -ldflags "-X main.version=...".
var version = "dev"

func main() {
	if err := run(os.Args[1:]); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			os.Exit(0)
		}
		fmt.Fprintln(os.Stderr, "wolfvandoomstein:", err)
		var ue usageError
		if errors.As(err, &ue) {
			os.Exit(2)
		}
		os.Exit(1)
	}
}

// usageError marks command line errors (exit status 2).
type usageError struct{ error }

func (e usageError) Unwrap() error { return e.error }

func run(args []string) error {
	cfg, meta, err := config.Load(args, os.LookupEnv, os.Stdout)
	if err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return err
		}
		return usageError{err}
	}
	if meta.Version {
		fmt.Println("wolfvandoomstein", version)
		return nil
	}
	if meta.PrintConfig {
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		if err := enc.Encode(cfg); err != nil {
			return err
		}
	}
	if err := cfg.Validate(); err != nil {
		return fmt.Errorf("invalid configuration:\n%w", err)
	}
	if meta.PrintConfig {
		return nil
	}
	if meta.CheckConfig {
		if err := checkFiles(cfg); err != nil {
			return err
		}
		fmt.Println("configuration OK")
		return nil
	}

	log := newLogger(cfg)
	slog.SetDefault(log)

	// --- identity --------------------------------------------------------
	root := os.Geteuid() == 0
	if root && cfg.User == "" && !cfg.AllowRoot {
		return errors.New("refusing to run as root: set -user to drop privileges after binding the ports " +
			"(or -allow-root, not recommended)")
	}
	owner := [2]int{-1, -1}
	if root && cfg.User != "" {
		uid, gid, err := sandbox.LookupIDs(cfg.User, cfg.Group)
		if err != nil {
			return fmt.Errorf("user %q: %w", cfg.User, err)
		}
		owner = [2]int{uid, gid}
	} else if cfg.User != "" {
		log.Debug("not running as root; -user ignored", "user", cfg.User)
	}

	// --- state ------------------------------------------------------------
	if err := prepareDataDir(cfg, owner, log); err != nil {
		return err
	}
	store, err := scores.Open(cfg.ScoresFile(), cfg.MaxScoresPerTable, cfg.MaxNameLength)
	if err != nil {
		return err
	}
	static, err := staticFS(cfg)
	if err != nil {
		return err
	}
	srv, err := server.New(server.Options{Config: cfg, Static: static, Store: store, Log: log, Version: version})
	if err != nil {
		return err
	}

	// --- listeners (while we may still be root / hold CAP_NET_BIND_SERVICE)
	var ls server.Listeners
	var bindPorts []int
	listen := func(addr string) (net.Listener, error) {
		ln, err := net.Listen("tcp", addr)
		if err != nil {
			return nil, fmt.Errorf("listen %s: %w", addr, err)
		}
		bindPorts = append(bindPorts, ln.Addr().(*net.TCPAddr).Port)
		return ln, nil
	}
	if ls.Main, err = listen(cfg.Addr()); err != nil {
		return err
	}
	if addr := cfg.RedirectAddr(); addr != "" {
		if ls.Redirect, err = listen(addr); err != nil {
			return err
		}
	}

	// Load lazily initialised data before the sandbox hides the files.
	_ = time.Now().Local().String()

	// --- sandbox ----------------------------------------------------------
	if err := applySandbox(cfg, bindPorts, log); err != nil {
		return err
	}
	if err := store.CheckWritable(); err != nil {
		return err
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	hup := make(chan os.Signal, 1)
	signal.Notify(hup, syscall.SIGHUP)
	defer signal.Stop(hup)
	go func() {
		for range hup {
			c := srv.Certs()
			if c == nil {
				log.Info("SIGHUP: nothing to reload (TLS disabled)")
				continue
			}
			if err := c.Reload(); err != nil {
				log.Error("certificate reload failed; keeping the previous certificate", "err", err)
			} else {
				log.Info("certificate reloaded")
			}
		}
	}()

	scheme := "http"
	if cfg.TLS {
		scheme = "https"
	}
	log.Info("Wolf van Doomstein listening", "version", version, "addr", ls.Main.Addr().String(), "scheme", scheme,
		"redirect", cfg.RedirectAddr(), "data", cfg.DataDir, "static", staticSource(cfg))
	err = srv.Serve(ctx, ls)
	log.Info("stopped")
	return err
}

// checkFiles performs the checks of -check-config that need the file
// system: TLS key pair, static directory.
func checkFiles(cfg *config.Config) error {
	if cfg.TLS {
		if _, err := tls.LoadX509KeyPair(cfg.TLSCert, cfg.TLSKey); err != nil {
			return fmt.Errorf("tls: %w", err)
		}
	}
	if cfg.StaticDir != "" {
		if _, err := staticFS(cfg); err != nil {
			return err
		}
	}
	return nil
}

// prepareDataDir creates the data directory (mode 0700) and, when the
// process will switch users, hands it and the score file to that user.
func prepareDataDir(cfg *config.Config, owner [2]int, log *slog.Logger) error {
	if err := os.MkdirAll(cfg.DataDir, 0o700); err != nil {
		return fmt.Errorf("data dir: %w", err)
	}
	if owner[0] >= 0 {
		for _, p := range []string{cfg.DataDir, cfg.ScoresFile()} {
			if err := os.Lchown(p, owner[0], owner[1]); err != nil && !errors.Is(err, fs.ErrNotExist) {
				return fmt.Errorf("chown %s: %w", p, err)
			}
		}
	}
	st, err := os.Stat(cfg.DataDir)
	if err != nil {
		return fmt.Errorf("data dir: %w", err)
	}
	if !st.IsDir() {
		return fmt.Errorf("data dir %s is not a directory", cfg.DataDir)
	}
	if st.Mode().Perm()&0o077 != 0 {
		if err := os.Chmod(cfg.DataDir, 0o700); err != nil {
			log.Warn("data dir is accessible by other users", "dir", cfg.DataDir, "mode", st.Mode().Perm().String())
		}
	}
	return nil
}

// staticFS returns the client files: the embedded copy, or -static-dir.
func staticFS(cfg *config.Config) (fs.FS, error) {
	if cfg.StaticDir == "" {
		return web.FS(), nil
	}
	if _, err := os.Stat(filepath.Join(cfg.StaticDir, "index.html")); err != nil {
		return nil, fmt.Errorf("static dir: %w", err)
	}
	return os.DirFS(cfg.StaticDir), nil
}

func staticSource(cfg *config.Config) string {
	if cfg.StaticDir == "" {
		return "embedded"
	}
	return cfg.StaticDir
}

func applySandbox(cfg *config.Config, bindPorts []int, log *slog.Logger) error {
	opts := sandbox.Options{
		User: cfg.User, Group: cfg.Group, Strict: cfg.SandboxStrict, Log: log,
		BindPorts: bindPorts,
		ReadWrite: []string{cfg.DataDir},
	}
	if cfg.Sandbox {
		opts.NoNewPrivs, opts.Landlock, opts.Seccomp, opts.DropCaps =
			cfg.NoNewPrivs, cfg.Landlock, cfg.Seccomp, cfg.DropCapabilities
	} else {
		log.Warn("sandbox disabled by configuration")
	}
	if cfg.StaticDir != "" {
		opts.ReadOnly = append(opts.ReadOnly, cfg.StaticDir)
	}
	if cfg.TLS {
		// The directories as well: renewals replace the files.
		opts.ReadOnly = append(opts.ReadOnly, cfg.TLSCert, cfg.TLSKey, filepath.Dir(cfg.TLSCert), filepath.Dir(cfg.TLSKey))
	}
	if cfg.ACMEWebroot != "" {
		opts.ReadOnly = append(opts.ReadOnly, cfg.ACMEWebroot)
	}
	rep, err := sandbox.Apply(opts)
	if err != nil {
		return fmt.Errorf("sandbox: %w", err)
	}
	if os.Geteuid() == 0 {
		if !cfg.AllowRoot {
			return errors.New("still running as root after the privilege drop")
		}
		log.Warn("running as root (allow-root); set user to drop privileges")
	}
	log.Info("sandbox", "uid", os.Geteuid(), "userSwitched", rep.UserSwitched, "noNewPrivs", rep.NoNewPrivs,
		"landlockABI", rep.LandlockABI, "capsDropped", rep.CapsDropped, "seccomp", rep.Seccomp)
	return nil
}

func newLogger(cfg *config.Config) *slog.Logger {
	var lvl slog.Level
	_ = lvl.UnmarshalText([]byte(cfg.LogLevel))
	o := &slog.HandlerOptions{Level: lvl}
	if cfg.LogFormat == "json" {
		return slog.New(slog.NewJSONHandler(os.Stderr, o))
	}
	return slog.New(slog.NewTextHandler(os.Stderr, o))
}
