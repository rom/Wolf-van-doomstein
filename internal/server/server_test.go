package server

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"io"
	"log/slog"
	"math/big"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/rom/Wolf-van-doomstein/internal/config"
	"github.com/rom/Wolf-van-doomstein/internal/scores"
)

var quiet = slog.New(slog.NewTextHandler(io.Discard, nil))

func testConfig(t *testing.T, args ...string) *config.Config {
	t.Helper()
	c, _, err := config.Load(append([]string{"-data-dir", t.TempDir()}, args...), func(string) (string, bool) { return "", false }, io.Discard)
	if err != nil {
		t.Fatal(err)
	}
	if err := c.Validate(); err != nil {
		t.Fatal(err)
	}
	return c
}

var testFS = fstest.MapFS{
	"index.html":         {Data: []byte("<!doctype html><title>t</title>")},
	"js/main.js":         {Data: []byte("console.log(1)")},
	"js/mod.mjs":         {Data: []byte("export {}")},
	"css/app.css":        {Data: []byte("body{}")},
	"img/logo.svg":       {Data: []byte("<svg/>")},
	"app.webmanifest":    {Data: []byte("{}")},
	"fonts/f.woff2":      {Data: []byte("wOF2")},
	"wasm/x.wasm":        {Data: []byte("\x00asm")},
	".secret":            {Data: []byte("no")},
	"sub/.hidden/x.js":   {Data: []byte("no")},
	"emptydir/README.md": {Data: []byte("x")},
}

func newTestServer(t *testing.T, args ...string) (*Server, http.Handler) {
	t.Helper()
	c := testConfig(t, args...)
	st, err := scores.Open(c.ScoresFile(), c.MaxScoresPerTable, c.MaxNameLength)
	if err != nil {
		t.Fatal(err)
	}
	s, err := New(Options{Config: c, Static: testFS, Store: st, Log: quiet, Version: "test"})
	if err != nil {
		t.Fatal(err)
	}
	return s, s.Handler()
}

func do(h http.Handler, method, target string, body string, hdr map[string]string) *httptest.ResponseRecorder {
	var r io.Reader
	if body != "" {
		r = strings.NewReader(body)
	}
	req := httptest.NewRequest(method, target, r)
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

var jsonHdr = map[string]string{"Content-Type": "application/json"}

func TestHealthz(t *testing.T) {
	_, h := newTestServer(t)
	rec := do(h, "GET", "/healthz", "", nil)
	if rec.Code != 200 || rec.Body.String() != "ok" {
		t.Fatalf("%d %q", rec.Code, rec.Body.String())
	}
	if rec := do(h, "HEAD", "/healthz", "", nil); rec.Code != 200 {
		t.Fatalf("HEAD %d", rec.Code)
	}
	if rec := do(h, "POST", "/healthz", "", nil); rec.Code != 405 {
		t.Fatalf("POST %d", rec.Code)
	}
}

func TestSecurityHeaders(t *testing.T) {
	_, h := newTestServer(t, "-frame-ancestors", "'self' https://arcade.example.com")
	for _, p := range []string{"/", "/healthz", "/api/config", "/nope"} {
		rec := do(h, "GET", p, "", nil)
		hd := rec.Header()
		csp := hd.Get("Content-Security-Policy")
		if !strings.Contains(csp, "default-src 'self'") || !strings.HasSuffix(csp, "frame-ancestors 'self' https://arcade.example.com") {
			t.Errorf("%s: CSP %q", p, csp)
		}
		if hd.Get("X-Content-Type-Options") != "nosniff" || hd.Get("Referrer-Policy") != "no-referrer" ||
			hd.Get("Cross-Origin-Resource-Policy") != "same-origin" || !strings.Contains(hd.Get("Permissions-Policy"), "camera=()") {
			t.Errorf("%s: headers %v", p, hd)
		}
		if hd.Get("X-Frame-Options") != "" || hd.Get("Cross-Origin-Opener-Policy") != "" {
			t.Errorf("%s: framing must stay possible", p)
		}
		if hd.Get("Strict-Transport-Security") != "" {
			t.Errorf("%s: HSTS without TLS", p)
		}
	}
}

func TestConfigEndpoint(t *testing.T) {
	_, h := newTestServer(t, "-start-level", "7", "-music=false", "-allow-score-submit=false", "-unlock-all-levels")
	rec := do(h, "GET", "/api/config", "", nil)
	var c map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &c); err != nil {
		t.Fatal(err)
	}
	if c["startLevel"] != 7.0 || c["music"] != false || c["highscores"] != false || c["unlockAllLevels"] != true ||
		c["version"] != "test" || c["defaultDifficulty"] != "normal" || c["title"] != "Wolf van Doomstein" ||
		c["maxNameLength"] != 16.0 || len(c["difficulties"].([]any)) != 6 {
		t.Fatalf("config %v", c)
	}
	if rec.Header().Get("Cache-Control") != "no-store" {
		t.Error("config must not be cached")
	}
}

func submit(h http.Handler, body string, hdr map[string]string) *httptest.ResponseRecorder {
	all := map[string]string{"Content-Type": "application/json"}
	for k, v := range hdr {
		all[k] = v
	}
	return do(h, "POST", "/api/scores", body, all)
}

func TestScoresFlow(t *testing.T) {
	_, h := newTestServer(t, "-score-rate-limit", "100")
	rec := do(h, "GET", "/api/scores?difficulty=all", "", nil)
	if rec.Code != 200 || strings.TrimSpace(rec.Body.String()) != `{"difficulty":"all","scores":[]}` {
		t.Fatalf("empty: %d %s", rec.Code, rec.Body.String())
	}
	rec = submit(h, `{"name":"  Ada‮ ","score":12345,"level":3,"difficulty":"hard","kills":10,"secrets":1,"timeSec":120,"xp":50,"won":false,"extra":1}`, nil)
	if rec.Code != 200 {
		t.Fatalf("submit: %d %s", rec.Code, rec.Body.String())
	}
	var res struct {
		Accepted bool           `json:"accepted"`
		Rank     int            `json:"rank"`
		Scores   []scores.Entry `json:"scores"`
	}
	json.Unmarshal(rec.Body.Bytes(), &res)
	if !res.Accepted || res.Rank != 1 || len(res.Scores) != 1 || res.Scores[0].Name != "Ada" || res.Scores[0].Date == "" {
		t.Fatalf("result %+v", res)
	}
	submit(h, `{"name":"Bob","score":500,"level":2,"difficulty":"easy","timeSec":60}`, nil)

	rec = do(h, "GET", "/api/scores", "", nil)
	var all struct {
		Difficulty string         `json:"difficulty"`
		Scores     []scores.Entry `json:"scores"`
	}
	json.Unmarshal(rec.Body.Bytes(), &all)
	if all.Difficulty != "all" || len(all.Scores) != 2 || all.Scores[0].Difficulty != "hard" || all.Scores[1].Name != "Bob" {
		t.Fatalf("all %+v", all)
	}
	rec = do(h, "GET", "/api/scores?difficulty=easy", "", nil)
	json.Unmarshal(rec.Body.Bytes(), &all)
	if all.Difficulty != "easy" || len(all.Scores) != 1 {
		t.Fatalf("easy %+v", all)
	}
	if rec := do(h, "GET", "/api/scores?difficulty=nightmare", "", nil); rec.Code != 400 {
		t.Fatalf("bad difficulty %d", rec.Code)
	}
}

func TestSubmitRejections(t *testing.T) {
	_, h := newTestServer(t, "-score-rate-limit", "1000")
	good := `{"name":"x","score":1,"level":1,"difficulty":"normal"}`
	cases := []struct {
		name string
		code int
		body string
		hdr  map[string]string
	}{
		{"implausible", 400, `{"name":"x","score":999999999,"level":1,"difficulty":"normal"}`, nil},
		{"bad json", 400, `{"name":`, nil},
		{"trailing", 400, good + `{}`, nil},
		{"too large", 413, `{"name":"` + strings.Repeat("a", 5000) + `"}`, nil},
		{"content type", 415, good, map[string]string{"Content-Type": "text/plain"}},
		{"cross origin", 403, good, map[string]string{"Origin": "https://evil.example"}},
		{"null origin", 403, good, map[string]string{"Origin": "null"}},
		{"cross site", 403, good, map[string]string{"Sec-Fetch-Site": "cross-site"}},
		{"same origin", 200, good, map[string]string{"Origin": "http://example.com", "Sec-Fetch-Site": "same-origin"}},
		{"same origin other scheme", 200, good, map[string]string{"Origin": "https://example.com"}},
	}
	for _, c := range cases {
		if rec := submit(h, c.body, c.hdr); rec.Code != c.code {
			t.Errorf("%s: got %d %s, want %d", c.name, rec.Code, rec.Body.String(), c.code)
		}
	}
	if rec := do(h, "DELETE", "/api/scores", "", nil); rec.Code != 405 {
		t.Errorf("DELETE: %d", rec.Code)
	}
	if rec := do(h, "GET", "/api/nothing", "", nil); rec.Code != 404 || !strings.Contains(rec.Header().Get("Content-Type"), "json") {
		t.Errorf("unknown api: %d", rec.Code)
	}
}

func TestSubmitDisabled(t *testing.T) {
	_, h := newTestServer(t, "-allow-score-submit=false")
	if rec := submit(h, `{"name":"x","score":1,"level":1,"difficulty":"normal"}`, nil); rec.Code != 403 {
		t.Fatalf("%d", rec.Code)
	}
}

func TestRateLimitAndTrustedProxies(t *testing.T) {
	_, h := newTestServer(t, "-score-rate-limit", "2", "-trusted-proxies", "192.0.2.0/24")
	body := `{"name":"x","score":1,"level":1,"difficulty":"normal"}`
	send := func(xff string) int {
		req := httptest.NewRequest("POST", "/api/scores", strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.RemoteAddr = "192.0.2.1:1234" // the trusted proxy
		if xff != "" {
			req.Header.Set("X-Forwarded-For", xff)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec.Code
	}
	if send("198.51.100.1") != 200 || send("198.51.100.1") != 200 {
		t.Fatal("first two must pass")
	}
	if c := send("198.51.100.1"); c != 429 {
		t.Fatalf("third: %d", c)
	}
	// a different client behind the same proxy has its own budget, and a
	// forged left-most entry does not help the limited client
	if c := send("198.51.100.2"); c != 200 {
		t.Fatalf("other client: %d", c)
	}
	if c := send("10.9.9.9, 198.51.100.1"); c != 429 {
		t.Fatalf("forged XFF: %d", c)
	}
}

func TestClientIP(t *testing.T) {
	r := ipResolver{trusted: testConfig(t, "-trusted-proxies", "127.0.0.1/32,::1/128,10.0.0.0/8").TrustedProxyPrefixes()}
	cases := []struct{ remote, xff, real, want string }{
		{"203.0.113.5:1", "1.2.3.4", "", "203.0.113.5"}, // untrusted peer: headers ignored
		{"127.0.0.1:1", "1.2.3.4", "", "1.2.3.4"},
		{"127.0.0.1:1", "6.6.6.6, 1.2.3.4, 10.0.0.2", "", "1.2.3.4"},
		{"[::1]:1", "", "1.2.3.4", "1.2.3.4"},
		{"127.0.0.1:1", "", "", "127.0.0.1"},
		{"127.0.0.1:1", "garbage", "", "127.0.0.1"},
	}
	for _, c := range cases {
		req := httptest.NewRequest("GET", "/", nil)
		req.RemoteAddr = c.remote
		if c.xff != "" {
			req.Header.Set("X-Forwarded-For", c.xff)
		}
		if c.real != "" {
			req.Header.Set("X-Real-IP", c.real)
		}
		if got := r.ClientIP(req); got != c.want {
			t.Errorf("%+v: got %s", c, got)
		}
	}
}

func TestStatic(t *testing.T) {
	_, h := newTestServer(t)
	cases := []struct {
		path, ctype, cache string
		code               int
	}{
		{"/", "text/html; charset=utf-8", "no-cache", 200},
		{"/index.html", "text/html; charset=utf-8", "no-cache", 200},
		{"/js/main.js", "text/javascript; charset=utf-8", "public, max-age=300", 200},
		{"/js/mod.mjs", "text/javascript; charset=utf-8", "", 200},
		{"/css/app.css", "text/css; charset=utf-8", "", 200},
		{"/img/logo.svg", "image/svg+xml", "", 200},
		{"/app.webmanifest", "application/manifest+json; charset=utf-8", "", 200},
		{"/fonts/f.woff2", "font/woff2", "", 200},
		{"/wasm/x.wasm", "application/wasm", "", 200},
		{"/js/", "", "", 404},
		{"/emptydir", "", "", 404},
		{"/.secret", "", "", 404},
		{"/sub/.hidden/x.js", "", "", 404},
		{"/missing.js", "", "", 404},
	}
	for _, c := range cases {
		rec := do(h, "GET", c.path, "", nil)
		if rec.Code != c.code {
			t.Errorf("%s: status %d, want %d", c.path, rec.Code, c.code)
			continue
		}
		if c.ctype != "" && rec.Header().Get("Content-Type") != c.ctype {
			t.Errorf("%s: Content-Type %q", c.path, rec.Header().Get("Content-Type"))
		}
		if c.cache != "" && rec.Header().Get("Cache-Control") != c.cache {
			t.Errorf("%s: Cache-Control %q", c.path, rec.Header().Get("Cache-Control"))
		}
	}
	if rec := do(h, "POST", "/index.html", "x", nil); rec.Code != 405 {
		t.Errorf("POST static: %d", rec.Code)
	}
}

func TestPanicRecovery(t *testing.T) {
	s, _ := newTestServer(t)
	h := s.recoverer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { panic("boom") }))
	if rec := do(h, "GET", "/", "", nil); rec.Code != 500 {
		t.Fatalf("%d", rec.Code)
	}
}

func TestRedirectServer(t *testing.T) {
	dir := t.TempDir()
	os.MkdirAll(filepath.Join(dir, ".well-known", "acme-challenge"), 0o755)
	os.WriteFile(filepath.Join(dir, ".well-known", "acme-challenge", "tok_EN-1"), []byte("proof"), 0o644)
	cert, key := writeCert(t, t.TempDir(), "a")
	s, _ := newTestServer(t, "-tls", "-tls-cert", cert, "-tls-key", key, "-port", "8443",
		"-http-redirect-port", "8081", "-acme-webroot", dir)
	h := s.RedirectServer().Handler
	rec := do(h, "GET", "http://game.example.com:8081/play?x=1", "", nil)
	if rec.Code != 301 || rec.Header().Get("Location") != "https://game.example.com:8443/play?x=1" {
		t.Fatalf("redirect %d %q", rec.Code, rec.Header().Get("Location"))
	}
	rec = do(h, "GET", "http://game.example.com/.well-known/acme-challenge/tok_EN-1", "", nil)
	if rec.Code != 200 || rec.Body.String() != "proof" {
		t.Fatalf("acme %d %q", rec.Code, rec.Body.String())
	}
	if rec := do(h, "GET", "http://game.example.com/.well-known/acme-challenge/..%2f..%2fetc", "", nil); rec.Code == 200 {
		t.Fatal("traversal")
	}
	// HSTS with TLS
	if rec := do(s.Handler(), "GET", "/healthz", "", nil); rec.Header().Get("Strict-Transport-Security") == "" {
		t.Fatal("HSTS missing")
	}
}

// writeCert writes a self-signed certificate with the given common name.
func writeCert(t *testing.T, dir, cn string) (certFile, keyFile string) {
	t.Helper()
	k, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(time.Now().UnixNano()), Subject: pkix.Name{CommonName: cn},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour),
		DNSNames: []string{"localhost"},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &k.PublicKey, k)
	if err != nil {
		t.Fatal(err)
	}
	kb, _ := x509.MarshalECPrivateKey(k)
	certFile, keyFile = filepath.Join(dir, "cert.pem"), filepath.Join(dir, "key.pem")
	os.WriteFile(certFile, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), 0o600)
	os.WriteFile(keyFile, pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: kb}), 0o600)
	return
}

func TestCertReload(t *testing.T) {
	dir := t.TempDir()
	certFile, keyFile := writeCert(t, dir, "first")
	cr, err := NewCertReloader(certFile, keyFile, quiet)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	cr.now = func() time.Time { return now }
	cn := func() string {
		c, err := cr.GetCertificate(&tls.ClientHelloInfo{})
		if err != nil {
			t.Fatal(err)
		}
		x, _ := x509.ParseCertificate(c.Certificate[0])
		return x.Subject.CommonName
	}
	if cn() != "first" {
		t.Fatal("initial")
	}
	writeCert(t, dir, "second")
	future := time.Now().Add(time.Minute)
	os.Chtimes(certFile, future, future)
	if cn() != "first" {
		t.Fatal("reloaded before the check interval")
	}
	now = now.Add(certCheckInterval + time.Second)
	if cn() != "second" {
		t.Fatal("mtime change not picked up")
	}
	// broken files keep the old certificate
	os.WriteFile(certFile, []byte("garbage"), 0o600)
	if err := cr.Reload(); err == nil {
		t.Fatal("reload of garbage succeeded")
	}
	if cn() != "second" {
		t.Fatal("old certificate lost")
	}
}

// TestTLSServe runs a real TLS listener.
func TestTLSServe(t *testing.T) {
	certFile, keyFile := writeCert(t, t.TempDir(), "localhost")
	s, _ := newTestServer(t, "-tls", "-tls-cert", certFile, "-tls-key", keyFile)
	ts := httptest.NewUnstartedServer(s.Handler())
	ts.TLS = s.TLSConfig()
	ts.Config.ErrorLog = slog.NewLogLogger(quiet.Handler(), slog.LevelError)
	ts.StartTLS()
	defer ts.Close()
	client := &http.Client{Transport: &http.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: true, MaxVersion: tls.VersionTLS11}}}
	if _, err := client.Get(ts.URL + "/healthz"); err == nil {
		t.Fatal("TLS 1.1 accepted")
	}
	client = &http.Client{Transport: &http.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: true}}}
	resp, err := client.Get(ts.URL + "/healthz")
	if err != nil {
		t.Fatal(err)
	}
	b, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if !bytes.Equal(b, []byte("ok")) {
		t.Fatalf("%q", b)
	}
}
