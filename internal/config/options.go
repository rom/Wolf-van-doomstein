package config

import (
	"bytes"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"strconv"
	"strings"
	"time"
)

// Meta holds the command line switches that are not configuration options.
type Meta struct {
	ConfigFile  string
	Version     bool
	PrintConfig bool
	CheckConfig bool
}

// option describes one configuration option. Its flag name is the
// canonical name; the JSON key and the environment variable are derived
// from it (see JSONKey and EnvName).
type option struct {
	name  string
	group string
	usage string
	value func(c *Config) flag.Value
}

// Option groups in the order they appear in the usage text.
const (
	gNet     = "Network"
	gTLS     = "TLS"
	gProxy   = "Reverse proxies and embedding"
	gLog     = "Logging"
	gScores  = "High scores"
	gGame    = "Game defaults (sent to the client)"
	gHTTP    = "HTTP limits"
	gSandbox = "Sandbox and privileges"
)

var groups = []string{gNet, gTLS, gProxy, gLog, gScores, gGame, gHTTP, gSandbox}

// options is the table of all configuration options.
var options = []option{
	{"listen", gNet, "IP address to listen on (0.0.0.0 = all IPv4, :: = all)", func(c *Config) flag.Value { return (*strVal)(&c.Listen) }},
	{"port", gNet, "TCP port of the game (HTTPS when tls is set)", func(c *Config) flag.Value { return (*intVal)(&c.Port) }},
	{"data-dir", gNet, "directory for persistent state (scores.json); created with mode 0700", func(c *Config) flag.Value { return (*strVal)(&c.DataDir) }},
	{"static-dir", gNet, "serve the browser client from this directory instead of the embedded copy (development)", func(c *Config) flag.Value { return (*strVal)(&c.StaticDir) }},

	{"tls", gTLS, "serve HTTPS on port", func(c *Config) flag.Value { return (*boolVal)(&c.TLS) }},
	{"tls-cert", gTLS, "certificate chain file (PEM); reloaded on SIGHUP and when it changes", func(c *Config) flag.Value { return (*strVal)(&c.TLSCert) }},
	{"tls-key", gTLS, "private key file (PEM)", func(c *Config) flag.Value { return (*strVal)(&c.TLSKey) }},
	{"tls-min-version", gTLS, "minimum TLS version: 1.2 or 1.3", func(c *Config) flag.Value { return (*strVal)(&c.TLSMinVersion) }},
	{"http-redirect-port", gTLS, "plain HTTP port that redirects to HTTPS and answers ACME challenges (0 = off)", func(c *Config) flag.Value { return (*intVal)(&c.HTTPRedirectPort) }},
	{"acme-webroot", gTLS, "serve /.well-known/acme-challenge/ from this directory on the redirect port", func(c *Config) flag.Value { return (*strVal)(&c.ACMEWebroot) }},
	{"hsts", gTLS, "send Strict-Transport-Security when TLS is enabled", func(c *Config) flag.Value { return (*boolVal)(&c.HSTS) }},

	{"trusted-proxies", gProxy, "comma separated CIDRs whose X-Forwarded-For / X-Real-IP headers are trusted", func(c *Config) flag.Value { return (*listVal)(&c.TrustedProxies) }},
	{"frame-ancestors", gProxy, "CSP frame-ancestors sources allowed to embed the game (space separated)", func(c *Config) flag.Value { return (*strVal)(&c.FrameAncestors) }},

	{"log-level", gLog, "debug, info, warn or error", func(c *Config) flag.Value { return (*strVal)(&c.LogLevel) }},
	{"log-format", gLog, "text or json", func(c *Config) flag.Value { return (*strVal)(&c.LogFormat) }},
	{"access-log", gLog, "log every HTTP request (level info)", func(c *Config) flag.Value { return (*boolVal)(&c.AccessLog) }},

	{"max-scores-per-table", gScores, "entries kept per difficulty table (the \"top N\")", func(c *Config) flag.Value { return (*intVal)(&c.MaxScoresPerTable) }},
	{"max-name-length", gScores, "maximum player name length in characters", func(c *Config) flag.Value { return (*intVal)(&c.MaxNameLength) }},
	{"score-rate-limit", gScores, "score submissions per minute per client IP (0 = unlimited)", func(c *Config) flag.Value { return (*intVal)(&c.ScoreRateLimit) }},
	{"allow-score-submit", gScores, "accept new high scores (false = read-only tables)", func(c *Config) flag.Value { return (*boolVal)(&c.AllowScoreSubmit) }},

	{"title", gGame, "game title shown by the client", func(c *Config) flag.Value { return (*strVal)(&c.Title) }},
	{"default-difficulty", gGame, "preselected difficulty: " + strings.Join(Difficulties, ", "), func(c *Config) flag.Value { return (*strVal)(&c.DefaultDifficulty) }},
	{"start-level", gGame, "level a new game starts on, 1-40 (testing)", func(c *Config) flag.Value { return (*intVal)(&c.StartLevel) }},
	{"music", gGame, "music enabled by default", func(c *Config) flag.Value { return (*boolVal)(&c.Music) }},
	{"sfx", gGame, "sound effects enabled by default", func(c *Config) flag.Value { return (*boolVal)(&c.SFX) }},
	{"default-theme", gGame, "default visual theme of the client", func(c *Config) flag.Value { return (*strVal)(&c.DefaultTheme) }},
	{"unlock-all-levels", gGame, "let the level select offer every level", func(c *Config) flag.Value { return (*boolVal)(&c.UnlockAllLevels) }},

	{"read-timeout", gHTTP, "maximum time to read a whole request (0 = none)", func(c *Config) flag.Value { return (*durVal)(&c.ReadTimeout) }},
	{"read-header-timeout", gHTTP, "maximum time to read the request headers", func(c *Config) flag.Value { return (*durVal)(&c.ReadHeaderTimeout) }},
	{"write-timeout", gHTTP, "maximum time to write a response (0 = none)", func(c *Config) flag.Value { return (*durVal)(&c.WriteTimeout) }},
	{"idle-timeout", gHTTP, "keep-alive idle timeout", func(c *Config) flag.Value { return (*durVal)(&c.IdleTimeout) }},
	{"shutdown-timeout", gHTTP, "grace period for open requests on SIGTERM/SIGINT", func(c *Config) flag.Value { return (*durVal)(&c.ShutdownTimeout) }},
	{"max-body-bytes", gHTTP, "maximum request body size (score submissions)", func(c *Config) flag.Value { return (*int64Val)(&c.MaxBodyBytes) }},
	{"max-header-bytes", gHTTP, "maximum size of the request headers", func(c *Config) flag.Value { return (*intVal)(&c.MaxHeaderBytes) }},

	{"sandbox", gSandbox, "master switch: false disables landlock, seccomp, no-new-privs and drop-capabilities", func(c *Config) flag.Value { return (*boolVal)(&c.Sandbox) }},
	{"landlock", gSandbox, "restrict file system access and TCP ports with Landlock (Linux >= 5.13)", func(c *Config) flag.Value { return (*boolVal)(&c.Landlock) }},
	{"seccomp", gSandbox, "install a seccomp-bpf filter denying dangerous system calls", func(c *Config) flag.Value { return (*boolVal)(&c.Seccomp) }},
	{"no-new-privs", gSandbox, "set PR_SET_NO_NEW_PRIVS (implied by landlock and seccomp)", func(c *Config) flag.Value { return (*boolVal)(&c.NoNewPrivs) }},
	{"drop-capabilities", gSandbox, "drop all Linux capabilities after binding the ports", func(c *Config) flag.Value { return (*boolVal)(&c.DropCapabilities) }},
	{"sandbox-strict", gSandbox, "exit when a sandbox mechanism cannot be applied (default: warn and continue)", func(c *Config) flag.Value { return (*boolVal)(&c.SandboxStrict) }},
	{"user", gSandbox, "when started as root: switch to this user after binding the ports", func(c *Config) flag.Value { return (*strVal)(&c.User) }},
	{"group", gSandbox, "group for user (default: the user's primary group)", func(c *Config) flag.Value { return (*strVal)(&c.Group) }},
	{"allow-root", gSandbox, "allow running as root without user (not recommended)", func(c *Config) flag.Value { return (*boolVal)(&c.AllowRoot) }},
}

// JSONKey returns the JSON key of a flag name: "tls-cert" -> "tlsCert".
func JSONKey(flagName string) string {
	parts := strings.Split(flagName, "-")
	for i := 1; i < len(parts); i++ {
		if parts[i] != "" {
			parts[i] = strings.ToUpper(parts[i][:1]) + parts[i][1:]
		}
	}
	return strings.Join(parts, "")
}

// EnvName returns the environment variable of a flag name:
// "tls-cert" -> "WVD_TLS_CERT".
func EnvName(flagName string) string {
	return "WVD_" + strings.ToUpper(strings.ReplaceAll(flagName, "-", "_"))
}

// OptionNames returns all option flag names in table order.
func OptionNames() []string {
	out := make([]string, len(options))
	for i, o := range options {
		out[i] = o.name
	}
	return out
}

func newFlagSet(c *Config, m *Meta) *flag.FlagSet {
	fs := flag.NewFlagSet("wolfvandoomstein", flag.ContinueOnError)
	// Errors are returned to the caller; the usage text is only printed
	// for -h (see Load).
	fs.SetOutput(io.Discard)
	fs.Usage = func() {}
	fs.StringVar(&m.ConfigFile, "config", "", "JSON configuration file")
	fs.BoolVar(&m.Version, "version", false, "print the version and exit")
	fs.BoolVar(&m.PrintConfig, "print-config", false, "print the effective configuration as JSON and exit")
	fs.BoolVar(&m.CheckConfig, "check-config", false, "validate the configuration and exit")
	for _, o := range options {
		fs.Var(o.value(c), o.name, o.usage)
	}
	return fs
}

// Load reads the configuration from defaults, the JSON file, the
// environment (looked up with env) and the command line arguments args
// (without the program name). It does not validate; call Validate.
// -h/-help returns flag.ErrHelp after printing the usage text to usageOut.
func Load(args []string, env func(string) (string, bool), usageOut io.Writer) (*Config, Meta, error) {
	// Pass 1: parse the command line on a scratch configuration, to find
	// -config and to report syntax errors before anything else happens.
	var meta Meta
	if err := newFlagSet(Default(), &meta).Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			writeUsage(usageOut)
			return nil, meta, err
		}
		return nil, meta, fmt.Errorf("%w (run with -h for help)", err)
	}
	if meta.ConfigFile == "" {
		if v, ok := env("WVD_CONFIG"); ok && v != "" {
			meta.ConfigFile = v
		}
	}

	cfg := Default()
	if meta.ConfigFile != "" {
		if err := cfg.loadFile(meta.ConfigFile); err != nil {
			return nil, meta, err
		}
	}

	// Environment variables.
	for _, o := range options {
		name := EnvName(o.name)
		v, ok := env(name)
		if !ok {
			continue
		}
		if err := o.value(cfg).Set(v); err != nil {
			return nil, meta, fmt.Errorf("environment variable %s=%q: %w", name, v, err)
		}
	}

	// Pass 2: the command line wins over everything.
	cfgFile := meta.ConfigFile
	fs := newFlagSet(cfg, &meta)
	if err := fs.Parse(args); err != nil {
		return nil, meta, err
	}
	if meta.ConfigFile == "" {
		meta.ConfigFile = cfgFile
	}
	if fs.NArg() > 0 {
		return nil, meta, fmt.Errorf("unexpected arguments: %q (all options are flags, see -h)", fs.Args())
	}
	cfg.absPaths()
	return cfg, meta, nil
}

// loadFile merges a JSON configuration file into c. Unknown keys and
// trailing data are errors.
func (c *Config) loadFile(path string) error {
	b, err := os.ReadFile(path)
	if err != nil {
		return fmt.Errorf("configuration file: %w", err)
	}
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.DisallowUnknownFields()
	if err := dec.Decode(c); err != nil {
		return fmt.Errorf("configuration file %s: %w", path, describeJSONError(b, err))
	}
	if dec.More() {
		return fmt.Errorf("configuration file %s: unexpected data after the JSON object", path)
	}
	return nil
}

// describeJSONError adds line numbers to JSON syntax and type errors.
func describeJSONError(b []byte, err error) error {
	var off int64 = -1
	var se *json.SyntaxError
	var te *json.UnmarshalTypeError
	switch {
	case errors.As(err, &se):
		off = se.Offset
	case errors.As(err, &te):
		off = te.Offset
		if te.Field != "" {
			err = fmt.Errorf("key %q: expected %s, got JSON %s", te.Field, te.Type, te.Value)
		}
	}
	if off >= 0 && off <= int64(len(b)) {
		line := 1 + bytes.Count(b[:off], []byte("\n"))
		return fmt.Errorf("line %d: %w", line, err)
	}
	return err
}

// --- flag.Value implementations -------------------------------------------

type strVal string

func (v *strVal) String() string     { return string(*v) }
func (v *strVal) Set(s string) error { *v = strVal(s); return nil }

type intVal int

func (v *intVal) String() string { return strconv.Itoa(int(*v)) }
func (v *intVal) Set(s string) error {
	n, err := strconv.Atoi(strings.TrimSpace(s))
	if err != nil {
		return errors.New("not an integer")
	}
	*v = intVal(n)
	return nil
}

type int64Val int64

func (v *int64Val) String() string { return strconv.FormatInt(int64(*v), 10) }
func (v *int64Val) Set(s string) error {
	n, err := strconv.ParseInt(strings.TrimSpace(s), 10, 64)
	if err != nil {
		return errors.New("not an integer")
	}
	*v = int64Val(n)
	return nil
}

type boolVal bool

func (v *boolVal) String() string   { return strconv.FormatBool(bool(*v)) }
func (v *boolVal) IsBoolFlag() bool { return true }
func (v *boolVal) Set(s string) error {
	switch strings.ToLower(strings.TrimSpace(s)) {
	case "1", "t", "true", "yes", "y", "on":
		*v = true
	case "0", "f", "false", "no", "n", "off":
		*v = false
	default:
		return errors.New("not a boolean (use true or false)")
	}
	return nil
}

type durVal Duration

func (v *durVal) String() string { return v.Duration.String() }
func (v *durVal) Set(s string) error {
	s = strings.TrimSpace(s)
	if n, err := strconv.ParseFloat(s, 64); err == nil {
		v.Duration = time.Duration(n * float64(time.Second))
		return nil
	}
	d, err := time.ParseDuration(s)
	if err != nil {
		return errors.New(`not a duration (e.g. "15s", "2m")`)
	}
	v.Duration = d
	return nil
}

type listVal StringList

func (v *listVal) String() string     { return strings.Join(*v, ",") }
func (v *listVal) Set(s string) error { *v = listVal(splitList(s)); return nil }
