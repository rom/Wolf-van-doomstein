// Package server is the HTTP front end of Wolf van Doomstein: the browser
// client, the configuration API and the high score API.
package server

import (
	"context"
	"crypto/tls"
	"errors"
	"io"
	"io/fs"
	"log/slog"
	"net"
	"net/http"
	"path"
	"strconv"
	"strings"
	"time"

	"github.com/rom/Wolf-van-doomstein/internal/config"
	"github.com/rom/Wolf-van-doomstein/internal/scores"
)

// Server bundles everything the HTTP layer needs.
type Server struct {
	cfg     *config.Config
	static  fs.FS
	store   *scores.Store
	log     *slog.Logger
	version string
	ips     ipResolver
	submit  *limiter
	certs   *CertReloader
	csp     string
}

// Options for New.
type Options struct {
	Config  *config.Config // validated configuration
	Static  fs.FS          // the browser client (index.html at the root)
	Store   *scores.Store
	Log     *slog.Logger
	Version string
}

// New creates the server. With TLS enabled it loads the certificate.
func New(o Options) (*Server, error) {
	if o.Config == nil || o.Static == nil || o.Store == nil {
		return nil, errors.New("server: Config, Static and Store are required")
	}
	log := o.Log
	if log == nil {
		log = slog.Default()
	}
	c := o.Config
	s := &Server{
		cfg: c, static: o.Static, store: o.Store, log: log, version: o.Version,
		ips:    ipResolver{trusted: c.TrustedProxyPrefixes()},
		submit: newLimiter(c.ScoreRateLimit, c.ScoreRateLimit),
		csp: "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
			"img-src 'self' data: blob:; media-src 'self' blob: data:; connect-src 'self'; " +
			"worker-src 'self' blob:; font-src 'self' data:; manifest-src 'self'; object-src 'none'; " +
			"base-uri 'none'; form-action 'self'; frame-ancestors " + strings.Join(strings.Fields(c.FrameAncestors), " "),
	}
	if c.TLS {
		cr, err := NewCertReloader(c.TLSCert, c.TLSKey, log)
		if err != nil {
			return nil, err
		}
		s.certs = cr
	}
	return s, nil
}

// Certs returns the certificate reloader (nil without TLS).
func (s *Server) Certs() *CertReloader { return s.certs }

// Handler returns the complete handler of the game port.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		io.WriteString(w, "ok")
	})
	mux.HandleFunc("GET /api/config", s.handleConfig)
	mux.HandleFunc("GET /api/scores", s.handleScores)
	mux.HandleFunc("POST /api/scores", s.handleSubmit)
	mux.HandleFunc("/api/scores", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Allow", "GET, HEAD, POST")
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
	})
	mux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		writeError(w, http.StatusNotFound, "not found")
	})
	mux.Handle("/", s.staticHandler())
	return s.recoverer(s.accessLog(s.securityHeaders(mux)))
}

// --- middleware --------------------------------------------------------------

// securityHeaders adds the security headers to every response. The game
// must stay embeddable by the arcade launcher, so there is deliberately no
// X-Frame-Options and no Cross-Origin-Opener-Policy; framing is governed by
// CSP frame-ancestors.
func (s *Server) securityHeaders(next http.Handler) http.Handler {
	hsts := s.cfg.TLS && s.cfg.HSTS
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Content-Security-Policy", s.csp)
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("Cross-Origin-Resource-Policy", "same-origin")
		h.Set("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=(), "+
			"serial=(), hid=(), midi=(), magnetometer=(), gyroscope=(), accelerometer=()")
		if hsts {
			h.Set("Strict-Transport-Security", "max-age=31536000")
		}
		next.ServeHTTP(w, r)
	})
}

type statusWriter struct {
	http.ResponseWriter
	status int
	n      int64
}

func (w *statusWriter) WriteHeader(code int) {
	if w.status == 0 {
		w.status = code
	}
	w.ResponseWriter.WriteHeader(code)
}

func (w *statusWriter) Write(b []byte) (int, error) {
	if w.status == 0 {
		w.status = http.StatusOK
	}
	n, err := w.ResponseWriter.Write(b)
	w.n += int64(n)
	return n, err
}

func (w *statusWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }

func (s *Server) accessLog(next http.Handler) http.Handler {
	if !s.cfg.AccessLog {
		return next
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		sw := &statusWriter{ResponseWriter: w}
		next.ServeHTTP(sw, r)
		if sw.status == 0 {
			sw.status = http.StatusOK
		}
		s.log.Info("http", "method", r.Method, "path", r.URL.Path, "status", sw.status, "bytes", sw.n,
			"dur", time.Since(start).Round(time.Microsecond), "ip", s.ips.ClientIP(r), "proto", r.Proto)
	})
}

func (s *Server) recoverer(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if v := recover(); v != nil {
				if v == http.ErrAbortHandler {
					panic(v)
				}
				s.log.Error("panic in handler", "err", v, "method", r.Method, "path", r.URL.Path)
				http.Error(w, "internal error", http.StatusInternalServerError)
			}
		}()
		next.ServeHTTP(w, r)
	})
}

// --- serving -----------------------------------------------------------------

// TLSConfig returns the hardened TLS configuration (TLS 1.2+, AEAD cipher
// suites with forward secrecy only, hybrid post-quantum key exchange first).
func (s *Server) TLSConfig() *tls.Config {
	minV := uint16(tls.VersionTLS12)
	if s.cfg.TLSMinVersion == "1.3" {
		minV = tls.VersionTLS13
	}
	return &tls.Config{
		MinVersion:       minV,
		GetCertificate:   s.certs.GetCertificate,
		CurvePreferences: []tls.CurveID{tls.X25519MLKEM768, tls.X25519, tls.CurveP256, tls.CurveP384},
		CipherSuites: []uint16{
			tls.TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384, tls.TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384,
			tls.TLS_ECDHE_ECDSA_WITH_CHACHA20_POLY1305, tls.TLS_ECDHE_RSA_WITH_CHACHA20_POLY1305,
			tls.TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256, tls.TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256,
		},
		NextProtos: []string{"h2", "http/1.1"},
	}
}

// HTTPServer returns the configured http.Server for the game port.
func (s *Server) HTTPServer() *http.Server {
	srv := &http.Server{
		Handler:           s.Handler(),
		ReadTimeout:       s.cfg.ReadTimeout.Duration,
		ReadHeaderTimeout: s.cfg.ReadHeaderTimeout.Duration,
		WriteTimeout:      s.cfg.WriteTimeout.Duration,
		IdleTimeout:       s.cfg.IdleTimeout.Duration,
		MaxHeaderBytes:    s.cfg.MaxHeaderBytes,
		ErrorLog:          slog.NewLogLogger(s.log.Handler(), slog.LevelDebug),
	}
	if s.cfg.TLS {
		srv.TLSConfig = s.TLSConfig()
	}
	return srv
}

// Listeners groups the opened sockets.
type Listeners struct {
	Main     net.Listener // the game (HTTP or HTTPS)
	Redirect net.Listener // optional HTTP→HTTPS redirect and ACME challenges
}

// Serve runs the servers until ctx ends or one of them fails, then shuts
// them down gracefully within the configured shutdown timeout.
func (s *Server) Serve(ctx context.Context, ls Listeners) error {
	main := s.HTTPServer()
	errc := make(chan error, 2)
	go func() {
		if s.cfg.TLS {
			errc <- main.ServeTLS(ls.Main, "", "")
		} else {
			errc <- main.Serve(ls.Main)
		}
	}()
	var rsrv *http.Server
	if ls.Redirect != nil {
		rsrv = s.RedirectServer()
		go func() { errc <- rsrv.Serve(ls.Redirect) }()
	}
	var err error
	select {
	case <-ctx.Done():
	case err = <-errc:
		if errors.Is(err, http.ErrServerClosed) {
			err = nil
		}
	}
	sctx, cancel := context.WithTimeout(context.Background(), s.cfg.ShutdownTimeout.Duration)
	defer cancel()
	err = errors.Join(err, shutdown(sctx, main))
	if rsrv != nil {
		err = errors.Join(err, shutdown(sctx, rsrv))
	}
	return err
}

func shutdown(ctx context.Context, srv *http.Server) error {
	if err := srv.Shutdown(ctx); err != nil {
		return srv.Close()
	}
	return nil
}

// RedirectServer answers plain HTTP: ACME http-01 challenges from the
// configured webroot, everything else is redirected to HTTPS on the same
// host name and the game port.
func (s *Server) RedirectServer() *http.Server {
	mux := http.NewServeMux()
	if s.cfg.ACMEWebroot != "" {
		const p = "/.well-known/acme-challenge/"
		files := http.FileServer(http.Dir(path.Join(s.cfg.ACMEWebroot, p)))
		mux.Handle("GET "+p, http.StripPrefix(p, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			// tokens are single path segments of base64url characters
			if r.URL.Path == "" || strings.Trim(r.URL.Path, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_") != "" {
				http.NotFound(w, r)
				return
			}
			w.Header().Set("Content-Type", "text/plain")
			files.ServeHTTP(w, r)
		})))
	}
	port := s.cfg.Port
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		host := hostOnly(r.Host)
		if !validHostname(host) {
			http.Error(w, "bad request", http.StatusBadRequest)
			return
		}
		if strings.Contains(host, ":") {
			host = "[" + host + "]"
		}
		target := "https://" + host
		if port != 443 {
			target += ":" + strconv.Itoa(port)
		}
		w.Header().Set("Cache-Control", "no-store")
		http.Redirect(w, r, target+r.URL.RequestURI(), http.StatusMovedPermanently)
	})
	return &http.Server{
		Handler: s.recoverer(mux), ReadTimeout: 5 * time.Second, ReadHeaderTimeout: 5 * time.Second,
		WriteTimeout: 10 * time.Second, IdleTimeout: 30 * time.Second, MaxHeaderBytes: 8 << 10,
		ErrorLog: slog.NewLogLogger(s.log.Handler(), slog.LevelDebug),
	}
}

// hostOnly strips the port (and IPv6 brackets) from a Host header value.
func hostOnly(hostport string) string {
	if h, _, err := net.SplitHostPort(hostport); err == nil {
		return h
	}
	return strings.TrimSuffix(strings.TrimPrefix(hostport, "["), "]")
}

// validHostname accepts DNS names and IP addresses.
func validHostname(h string) bool {
	if h == "" || len(h) > 253 {
		return false
	}
	if net.ParseIP(h) != nil {
		return true
	}
	for _, label := range strings.Split(strings.TrimSuffix(h, "."), ".") {
		if label == "" || len(label) > 63 || label[0] == '-' || label[len(label)-1] == '-' {
			return false
		}
		for _, c := range label {
			if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '-' || c == '_') {
				return false
			}
		}
	}
	return true
}
