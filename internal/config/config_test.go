package config

import (
	"bytes"
	"encoding/json"
	"errors"
	"flag"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

func noEnv(string) (string, bool) { return "", false }

func envMap(m map[string]string) func(string) (string, bool) {
	return func(k string) (string, bool) { v, ok := m[k]; return v, ok }
}

func TestDefaultsValid(t *testing.T) {
	c, _, err := Load(nil, noEnv, &bytes.Buffer{})
	if err != nil {
		t.Fatal(err)
	}
	if err := c.Validate(); err != nil {
		t.Fatalf("defaults invalid: %v", err)
	}
	if c.Port != 8080 || c.MaxScoresPerTable != 10 || c.DefaultDifficulty != "normal" || !filepath.IsAbs(c.DataDir) {
		t.Fatalf("unexpected defaults: %+v", c)
	}
}

// Every JSON key of Config must correspond to exactly one option, so that
// flags, environment variables and the configuration file stay in sync.
func TestOptionsCoverConfig(t *testing.T) {
	keys := map[string]bool{}
	rt := reflect.TypeOf(Config{})
	for i := 0; i < rt.NumField(); i++ {
		if tag := rt.Field(i).Tag.Get("json"); tag != "" {
			keys[tag] = true
		}
	}
	seen := map[string]bool{}
	for _, name := range OptionNames() {
		k := JSONKey(name)
		if !keys[k] {
			t.Errorf("option %s: JSON key %s not in Config", name, k)
		}
		if seen[k] {
			t.Errorf("duplicate option %s", name)
		}
		seen[k] = true
	}
	for k := range keys {
		if !seen[k] {
			t.Errorf("Config key %s has no option", k)
		}
	}
}

func TestPrecedence(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "c.json")
	os.WriteFile(file, []byte(`{"port": 9000, "title": "From file", "logLevel": "warn", "trustedProxies": ["10.0.0.0/8"], "idleTimeout": "5s"}`), 0o600)
	env := envMap(map[string]string{"WVD_PORT": "9100", "WVD_LOG_LEVEL": "error", "WVD_MUSIC": "false", "WVD_CONFIG": file})
	c, m, err := Load([]string{"-port", "9200", "-start-level", "5"}, env, &bytes.Buffer{})
	if err != nil {
		t.Fatal(err)
	}
	if m.ConfigFile != file {
		t.Fatalf("config file %q", m.ConfigFile)
	}
	if c.Port != 9200 {
		t.Errorf("flag must win: port %d", c.Port)
	}
	if c.LogLevel != "error" {
		t.Errorf("env must beat file: %s", c.LogLevel)
	}
	if c.Title != "From file" || c.IdleTimeout.Duration != 5*time.Second {
		t.Errorf("file values lost: %q %v", c.Title, c.IdleTimeout)
	}
	if c.Music {
		t.Error("WVD_MUSIC=false ignored")
	}
	if c.StartLevel != 5 {
		t.Error("start-level flag ignored")
	}
	if len(c.TrustedProxies) != 1 || c.TrustedProxies[0] != "10.0.0.0/8" {
		t.Errorf("trusted proxies %v", c.TrustedProxies)
	}
	if err := c.Validate(); err != nil {
		t.Fatal(err)
	}
}

func TestLauncherArgs(t *testing.T) {
	c, _, err := Load(strings.Fields("-listen 127.0.0.1 -port 19105 -data-dir /var/lib/x -trusted-proxies 127.0.0.1/32,::1/128"), noEnv, &bytes.Buffer{})
	if err != nil {
		t.Fatal(err)
	}
	if err := c.Validate(); err != nil {
		t.Fatal(err)
	}
	if len(c.TrustedProxyPrefixes()) != 2 || c.Addr() != "127.0.0.1:19105" {
		t.Fatalf("%v %s", c.TrustedProxyPrefixes(), c.Addr())
	}
}

func TestUnknownKey(t *testing.T) {
	file := filepath.Join(t.TempDir(), "c.json")
	os.WriteFile(file, []byte("{\n  \"port\": 1,\n  \"bogus\": true\n}"), 0o600)
	_, _, err := Load([]string{"-config", file}, noEnv, &bytes.Buffer{})
	if err == nil || !strings.Contains(err.Error(), "bogus") {
		t.Fatalf("expected unknown key error, got %v", err)
	}
	os.WriteFile(file, []byte("{\n  \"port\": \"x\"\n}"), 0o600)
	_, _, err = Load([]string{"-config", file}, noEnv, &bytes.Buffer{})
	if err == nil || !strings.Contains(err.Error(), "line 2") {
		t.Fatalf("expected type error with line, got %v", err)
	}
}

func TestBadEnv(t *testing.T) {
	_, _, err := Load(nil, envMap(map[string]string{"WVD_PORT": "eighty"}), &bytes.Buffer{})
	if err == nil || !strings.Contains(err.Error(), "WVD_PORT") {
		t.Fatalf("got %v", err)
	}
}

func TestValidation(t *testing.T) {
	cases := map[string][]string{
		"port":                 {"-port", "70000"},
		"listen":               {"-listen", "example.com"},
		"default-difficulty":   {"-default-difficulty", "nightmare"},
		"start-level":          {"-start-level", "41"},
		"tls-cert":             {"-tls"},
		"trusted-proxies":      {"-trusted-proxies", "10.0.0.0/33"},
		"frame-ancestors":      {"-frame-ancestors", "'self'; script-src *"},
		"log-level":            {"-log-level", "loud"},
		"max-scores-per-table": {"-max-scores-per-table", "0"},
		"max-body-bytes":       {"-max-body-bytes", "1"},
		"acme-webroot":         {"-acme-webroot", "/tmp"},
		"group":                {"-group", "games"},
	}
	for want, args := range cases {
		c, _, err := Load(args, noEnv, &bytes.Buffer{})
		if err != nil {
			t.Fatalf("%v: %v", args, err)
		}
		err = c.Validate()
		if err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%v: expected error about %s, got %v", args, want, err)
		}
	}
}

func TestHelp(t *testing.T) {
	var buf bytes.Buffer
	_, _, err := Load([]string{"-h"}, noEnv, &buf)
	if !errors.Is(err, flag.ErrHelp) {
		t.Fatal(err)
	}
	for _, s := range []string{"SANDBOX AND PRIVILEGES", "-max-scores-per-table VALUE", "WVD_DATA_DIR", `JSON "tlsCert"`} {
		if !strings.Contains(buf.String(), s) {
			t.Errorf("usage lacks %q", s)
		}
	}
}

// The example configuration shipped in configs/ must load and validate.
func TestExampleConfig(t *testing.T) {
	file := filepath.Join("..", "..", "configs", "wolfvandoomstein.json")
	if _, err := os.Stat(file); err != nil {
		t.Skip("example configuration not found")
	}
	c, _, err := Load([]string{"-config", file}, noEnv, &bytes.Buffer{})
	if err != nil {
		t.Fatal(err)
	}
	if err := c.Validate(); err != nil {
		t.Fatal(err)
	}
}

// -print-config output must be accepted as a configuration file.
func TestRoundTrip(t *testing.T) {
	c, _, _ := Load([]string{"-tls", "-tls-cert", "/a", "-tls-key", "/b", "-trusted-proxies", "::1"}, noEnv, &bytes.Buffer{})
	b, err := json.Marshal(c)
	if err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(t.TempDir(), "c.json")
	os.WriteFile(file, b, 0o600)
	c2, _, err := Load([]string{"-config", file}, noEnv, &bytes.Buffer{})
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(c, c2) {
		t.Fatalf("round trip differs:\n%+v\n%+v", c, c2)
	}
}
