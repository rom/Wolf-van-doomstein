// Package config loads and validates the Wolf van Doomstein server
// configuration.
//
// Sources, from lowest to highest precedence:
//
//  1. built-in defaults (Default)
//  2. a JSON configuration file (-config PATH or the WVD_CONFIG environment
//     variable); unknown keys are an error
//  3. environment variables WVD_<FLAG_NAME_IN_UPPER_SNAKE_CASE>, for example
//     WVD_DATA_DIR or WVD_TLS_CERT
//  4. command line flags
//
// Every option has exactly one name per source: the flag name (kebab-case),
// the JSON key (camelCase) and the environment variable (WVD_ + upper snake
// case of the flag name). The option table in options.go is the single
// source of truth for all three and for the -h usage text.
package config

import (
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/rom/Wolf-van-doomstein/internal/scores"
)

// Difficulties are the difficulty levels of the game, easiest first. They
// are also the names of the high score tables.
var Difficulties = scores.Difficulties

// MaxLevel is the number of levels of the game (level 40 is the megaboss).
const MaxLevel = scores.MaxLevel

// Duration is a time.Duration that (un)marshals as a Go duration string
// such as "15s" or "2m30s". Plain JSON numbers are read as seconds.
type Duration struct{ time.Duration }

// UnmarshalJSON implements json.Unmarshaler.
func (d *Duration) UnmarshalJSON(b []byte) error {
	var s string
	if err := json.Unmarshal(b, &s); err == nil {
		v, err := time.ParseDuration(s)
		if err != nil {
			return err
		}
		d.Duration = v
		return nil
	}
	var n float64
	if err := json.Unmarshal(b, &n); err != nil {
		return errors.New(`duration must be a string like "15s" or a number of seconds`)
	}
	d.Duration = time.Duration(n * float64(time.Second))
	return nil
}

// MarshalJSON implements json.Marshaler.
func (d Duration) MarshalJSON() ([]byte, error) { return json.Marshal(d.String()) }

// StringList is a list of strings. In JSON it may be written as an array or
// as one comma separated string; on the command line and in environment
// variables it is always comma separated.
type StringList []string

// UnmarshalJSON implements json.Unmarshaler.
func (l *StringList) UnmarshalJSON(b []byte) error {
	var s string
	if err := json.Unmarshal(b, &s); err == nil {
		*l = splitList(s)
		return nil
	}
	var a []string
	if err := json.Unmarshal(b, &a); err != nil {
		return errors.New("must be an array of strings or a comma separated string")
	}
	*l = nil
	for _, v := range a {
		if v = strings.TrimSpace(v); v != "" {
			*l = append(*l, v)
		}
	}
	return nil
}

// MarshalJSON implements json.Marshaler (an empty list is [], not null).
func (l StringList) MarshalJSON() ([]byte, error) {
	if l == nil {
		return []byte("[]"), nil
	}
	return json.Marshal([]string(l))
}

func splitList(s string) StringList {
	var out StringList
	for _, v := range strings.Split(s, ",") {
		if v = strings.TrimSpace(v); v != "" {
			out = append(out, v)
		}
	}
	return out
}

// Config is the complete server configuration. The JSON keys are the
// camelCase forms of the command line flag names.
type Config struct {
	// --- network -------------------------------------------------------
	Listen    string `json:"listen"`
	Port      int    `json:"port"`
	DataDir   string `json:"dataDir"`
	StaticDir string `json:"staticDir"`

	// --- TLS -----------------------------------------------------------
	TLS              bool   `json:"tls"`
	TLSCert          string `json:"tlsCert"`
	TLSKey           string `json:"tlsKey"`
	TLSMinVersion    string `json:"tlsMinVersion"`
	HTTPRedirectPort int    `json:"httpRedirectPort"`
	ACMEWebroot      string `json:"acmeWebroot"`
	HSTS             bool   `json:"hsts"`

	// --- proxies and embedding ------------------------------------------
	TrustedProxies StringList `json:"trustedProxies"`
	FrameAncestors string     `json:"frameAncestors"`

	// --- logging ---------------------------------------------------------
	LogLevel  string `json:"logLevel"`
	LogFormat string `json:"logFormat"`
	AccessLog bool   `json:"accessLog"`

	// --- high scores -----------------------------------------------------
	MaxScoresPerTable int  `json:"maxScoresPerTable"`
	MaxNameLength     int  `json:"maxNameLength"`
	ScoreRateLimit    int  `json:"scoreRateLimit"`
	AllowScoreSubmit  bool `json:"allowScoreSubmit"`

	// --- game defaults sent to the client ---------------------------------
	Title             string `json:"title"`
	DefaultDifficulty string `json:"defaultDifficulty"`
	StartLevel        int    `json:"startLevel"`
	Music             bool   `json:"music"`
	SFX               bool   `json:"sfx"`
	DefaultTheme      string `json:"defaultTheme"`
	UnlockAllLevels   bool   `json:"unlockAllLevels"`

	// --- HTTP limits -------------------------------------------------------
	ReadTimeout       Duration `json:"readTimeout"`
	ReadHeaderTimeout Duration `json:"readHeaderTimeout"`
	WriteTimeout      Duration `json:"writeTimeout"`
	IdleTimeout       Duration `json:"idleTimeout"`
	ShutdownTimeout   Duration `json:"shutdownTimeout"`
	MaxBodyBytes      int64    `json:"maxBodyBytes"`
	MaxHeaderBytes    int      `json:"maxHeaderBytes"`

	// --- sandbox -------------------------------------------------------------
	Sandbox          bool   `json:"sandbox"`
	Landlock         bool   `json:"landlock"`
	Seccomp          bool   `json:"seccomp"`
	NoNewPrivs       bool   `json:"noNewPrivs"`
	DropCapabilities bool   `json:"dropCapabilities"`
	SandboxStrict    bool   `json:"sandboxStrict"`
	User             string `json:"user"`
	Group            string `json:"group"`
	AllowRoot        bool   `json:"allowRoot"`

	// proxies is TrustedProxies parsed by Validate.
	proxies []netip.Prefix
}

// Default returns the built-in defaults.
func Default() *Config {
	return &Config{
		Listen:            "0.0.0.0",
		Port:              8080,
		DataDir:           "./data",
		TLSMinVersion:     "1.2",
		HSTS:              true,
		FrameAncestors:    "'self'",
		LogLevel:          "info",
		LogFormat:         "text",
		AccessLog:         false,
		MaxScoresPerTable: 10,
		MaxNameLength:     16,
		ScoreRateLimit:    6,
		AllowScoreSubmit:  true,
		Title:             "Wolf van Doomstein",
		DefaultDifficulty: "normal",
		StartLevel:        1,
		Music:             true,
		SFX:               true,
		DefaultTheme:      "classic",
		ReadTimeout:       Duration{30 * time.Second},
		ReadHeaderTimeout: Duration{10 * time.Second},
		WriteTimeout:      Duration{60 * time.Second},
		IdleTimeout:       Duration{120 * time.Second},
		ShutdownTimeout:   Duration{10 * time.Second},
		MaxBodyBytes:      4096,
		MaxHeaderBytes:    16 << 10,
		Sandbox:           true,
		Landlock:          true,
		Seccomp:           true,
		NoNewPrivs:        true,
		DropCapabilities:  true,
	}
}

// Addr returns the listen address of the main (game) server.
func (c *Config) Addr() string {
	return net.JoinHostPort(c.Listen, fmt.Sprint(c.Port))
}

// RedirectAddr returns the listen address of the HTTP→HTTPS redirect
// server ("" when disabled).
func (c *Config) RedirectAddr() string {
	if !c.TLS || c.HTTPRedirectPort == 0 {
		return ""
	}
	return net.JoinHostPort(c.Listen, fmt.Sprint(c.HTTPRedirectPort))
}

// ScoresFile is the path of the high score file.
func (c *Config) ScoresFile() string { return filepath.Join(c.DataDir, "scores.json") }

// TrustedProxyPrefixes returns the parsed trusted proxy networks. Only valid
// after Validate.
func (c *Config) TrustedProxyPrefixes() []netip.Prefix { return c.proxies }

// IsDifficulty reports whether d is a known difficulty.
func IsDifficulty(d string) bool { return slices.Contains(Difficulties, d) }

// absPaths turns relative paths into absolute ones (relative to the
// current working directory), so that they stay valid whatever happens
// later and Landlock rules can be built from them.
func (c *Config) absPaths() {
	for _, p := range []*string{&c.DataDir, &c.StaticDir, &c.TLSCert, &c.TLSKey, &c.ACMEWebroot} {
		if *p == "" || filepath.IsAbs(*p) {
			continue
		}
		if a, err := filepath.Abs(*p); err == nil {
			*p = a
		}
	}
}

// Validate checks the configuration and returns all problems at once.
func (c *Config) Validate() error {
	var errs []error
	bad := func(format string, a ...any) { errs = append(errs, fmt.Errorf(format, a...)) }
	validPort := func(p int) bool { return p > 0 && p < 65536 }

	if c.Listen != "" && net.ParseIP(c.Listen) == nil {
		bad("listen: %q is not an IP address (use 0.0.0.0, :: or 127.0.0.1)", c.Listen)
	}
	if !validPort(c.Port) {
		bad("port: %d is out of range 1-65535", c.Port)
	}
	if c.DataDir == "" {
		bad("data-dir: must not be empty")
	}

	if c.TLS {
		if c.TLSCert == "" || c.TLSKey == "" {
			bad("tls: tls-cert and tls-key are required when TLS is enabled")
		}
		if c.TLSMinVersion != "1.2" && c.TLSMinVersion != "1.3" {
			bad("tls-min-version: must be 1.2 or 1.3, not %q", c.TLSMinVersion)
		}
		if c.HTTPRedirectPort != 0 {
			if !validPort(c.HTTPRedirectPort) {
				bad("http-redirect-port: %d is out of range 1-65535 (0 disables it)", c.HTTPRedirectPort)
			} else if c.HTTPRedirectPort == c.Port {
				bad("http-redirect-port: must differ from port %d", c.Port)
			}
		}
	} else if c.HTTPRedirectPort < 0 || c.HTTPRedirectPort > 65535 {
		bad("http-redirect-port: %d is out of range 0-65535", c.HTTPRedirectPort)
	}
	if c.ACMEWebroot != "" && c.HTTPRedirectPort == 0 {
		bad("acme-webroot: only served by the redirect server; set http-redirect-port as well")
	}

	c.proxies = nil
	for _, p := range c.TrustedProxies {
		pf, err := parsePrefix(p)
		if err != nil {
			bad("trusted-proxies: %q is not a CIDR or IP address", p)
			continue
		}
		c.proxies = append(c.proxies, pf)
	}
	if err := validateFrameAncestors(c.FrameAncestors); err != nil {
		bad("frame-ancestors: %v", err)
	}

	switch c.LogLevel {
	case "debug", "info", "warn", "error":
	default:
		bad("log-level: must be debug, info, warn or error, not %q", c.LogLevel)
	}
	switch c.LogFormat {
	case "text", "json":
	default:
		bad("log-format: must be text or json, not %q", c.LogFormat)
	}

	if c.MaxScoresPerTable < 1 || c.MaxScoresPerTable > 1000 {
		bad("max-scores-per-table: %d is out of range 1-1000", c.MaxScoresPerTable)
	}
	if c.MaxNameLength < 1 || c.MaxNameLength > 64 {
		bad("max-name-length: %d is out of range 1-64", c.MaxNameLength)
	}
	if c.ScoreRateLimit < 0 || c.ScoreRateLimit > 10000 {
		bad("score-rate-limit: %d is out of range 0-10000 (0 = unlimited)", c.ScoreRateLimit)
	}

	if strings.TrimSpace(c.Title) == "" || len(c.Title) > 100 {
		bad("title: must be 1-100 bytes")
	}
	if !IsDifficulty(c.DefaultDifficulty) {
		bad("default-difficulty: must be one of %s, not %q", strings.Join(Difficulties, ", "), c.DefaultDifficulty)
	}
	if c.StartLevel < 1 || c.StartLevel > MaxLevel {
		bad("start-level: %d is out of range 1-%d", c.StartLevel, MaxLevel)
	}
	if !themeRe(c.DefaultTheme) {
		bad("default-theme: %q must be 1-32 characters of a-z, 0-9, - and _", c.DefaultTheme)
	}

	for name, d := range map[string]Duration{
		"read-timeout": c.ReadTimeout, "read-header-timeout": c.ReadHeaderTimeout,
		"write-timeout": c.WriteTimeout, "idle-timeout": c.IdleTimeout,
		"shutdown-timeout": c.ShutdownTimeout,
	} {
		if d.Duration < 0 || d.Duration > 24*time.Hour {
			bad("%s: %s is out of range 0-24h (0 = no timeout)", name, d)
		}
	}
	if c.ReadHeaderTimeout.Duration == 0 {
		bad("read-header-timeout: must be > 0 (slow loris protection)")
	}
	if c.MaxBodyBytes < 256 || c.MaxBodyBytes > 1<<20 {
		bad("max-body-bytes: %d is out of range 256-1048576", c.MaxBodyBytes)
	}
	if c.MaxHeaderBytes < 1024 || c.MaxHeaderBytes > 1<<20 {
		bad("max-header-bytes: %d is out of range 1024-1048576", c.MaxHeaderBytes)
	}

	if c.Group != "" && c.User == "" {
		bad("group: requires user")
	}
	for name, v := range map[string]string{"user": c.User, "group": c.Group} {
		if v != "" && !nameRe(v) {
			bad("%s: %q is not a valid user/group name or id", name, v)
		}
	}
	slices.SortFunc(errs, func(a, b error) int { return strings.Compare(a.Error(), b.Error()) })
	return errors.Join(errs...)
}

func parsePrefix(s string) (netip.Prefix, error) {
	if strings.Contains(s, "/") {
		p, err := netip.ParsePrefix(s)
		return p.Masked(), err
	}
	a, err := netip.ParseAddr(s)
	if err != nil {
		return netip.Prefix{}, err
	}
	return netip.PrefixFrom(a, a.BitLen()), nil
}

// validateFrameAncestors accepts a space separated list of CSP source
// expressions ('self', 'none', scheme sources and host sources).
func validateFrameAncestors(s string) error {
	fields := strings.Fields(s)
	if len(fields) == 0 {
		return errors.New("must not be empty (use 'none' to forbid framing)")
	}
	for _, f := range fields {
		switch f {
		case "'self'", "'none'":
			continue
		}
		if strings.HasPrefix(f, "'") {
			return fmt.Errorf("%q: only 'self' and 'none' are allowed as keywords", f)
		}
		for _, r := range f {
			if r <= ' ' || r >= 0x7f || strings.ContainsRune(`;,'"\`, r) {
				return fmt.Errorf("%q contains an invalid character", f)
			}
		}
		if f == "*" || f == "https:" || f == "http:" {
			continue
		}
		if !strings.Contains(f, ".") && !strings.Contains(f, "localhost") && !strings.HasSuffix(f, ":") {
			return fmt.Errorf("%q does not look like an origin (e.g. https://arcade.example.com)", f)
		}
	}
	return nil
}

func themeRe(s string) bool {
	if len(s) < 1 || len(s) > 32 {
		return false
	}
	for _, r := range s {
		if !(r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '-' || r == '_') {
			return false
		}
	}
	return true
}

func nameRe(s string) bool {
	if len(s) > 32 {
		return false
	}
	for i, r := range s {
		ok := r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '_' || r == '.' ||
			(r == '-' && i > 0) || (r == '$' && i == len(s)-1)
		if !ok {
			return false
		}
	}
	return s != ""
}
