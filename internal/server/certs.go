package server

import (
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"sync"
	"sync/atomic"
	"time"
)

// certCheckInterval is how often GetCertificate looks at the files'
// modification times.
const certCheckInterval = 10 * time.Second

// CertReloader serves the current TLS certificate and reloads it when
// Reload is called (SIGHUP) or when the certificate or key file changes on
// disk (checked at most every certCheckInterval during handshakes). On a
// failed reload the previous certificate stays active.
type CertReloader struct {
	certFile, keyFile string
	log               *slog.Logger

	cur       atomic.Pointer[tls.Certificate]
	lastCheck atomic.Int64 // unix nanoseconds

	mu    sync.Mutex // serialises reloads; guards stamp
	stamp fileStamp
	now   func() time.Time
}

// fileStamp identifies a version of the certificate and key files.
type fileStamp struct {
	certMod, keyMod   time.Time
	certSize, keySize int64
}

// NewCertReloader loads the key pair once; it fails if it cannot.
func NewCertReloader(certFile, keyFile string, log *slog.Logger) (*CertReloader, error) {
	if log == nil {
		log = slog.Default()
	}
	c := &CertReloader{certFile: certFile, keyFile: keyFile, log: log, now: time.Now}
	if err := c.Reload(); err != nil {
		return nil, err
	}
	return c, nil
}

func (c *CertReloader) statFiles() (fileStamp, error) {
	cs, err := os.Stat(c.certFile)
	if err != nil {
		return fileStamp{}, err
	}
	ks, err := os.Stat(c.keyFile)
	if err != nil {
		return fileStamp{}, err
	}
	return fileStamp{cs.ModTime(), ks.ModTime(), cs.Size(), ks.Size()}, nil
}

// Reload re-reads the key pair.
func (c *CertReloader) Reload() error {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.reloadLocked()
}

func (c *CertReloader) reloadLocked() error {
	st, _ := c.statFiles()
	kp, err := tls.LoadX509KeyPair(c.certFile, c.keyFile)
	if err != nil {
		return fmt.Errorf("loading TLS key pair: %w", err)
	}
	if kp.Leaf == nil && len(kp.Certificate) > 0 {
		kp.Leaf, _ = x509.ParseCertificate(kp.Certificate[0])
	}
	if kp.Leaf != nil && c.now().After(kp.Leaf.NotAfter) {
		c.log.Warn("TLS certificate has expired", "file", c.certFile, "notAfter", kp.Leaf.NotAfter)
	}
	c.cur.Store(&kp)
	c.stamp = st
	c.lastCheck.Store(c.now().UnixNano())
	return nil
}

// Leaf returns the parsed current certificate (may be nil).
func (c *CertReloader) Leaf() *x509.Certificate {
	if kp := c.cur.Load(); kp != nil {
		return kp.Leaf
	}
	return nil
}

// maybeReload reloads the files if their modification time or size
// changed since the last load. At most one check runs per interval.
func (c *CertReloader) maybeReload() {
	now := c.now().UnixNano()
	last := c.lastCheck.Load()
	if now-last < int64(certCheckInterval) || !c.lastCheck.CompareAndSwap(last, now) {
		return
	}
	st, err := c.statFiles()
	if err != nil {
		return // e.g. in the middle of a non-atomic replacement
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if st == c.stamp {
		return
	}
	if err := c.reloadLocked(); err != nil {
		c.log.Error("TLS certificate changed on disk but could not be loaded", "err", err)
		c.stamp = st // do not retry the same broken files on every handshake
		return
	}
	c.log.Info("TLS certificate reloaded (file changed)", "file", c.certFile)
}

// GetCertificate implements tls.Config.GetCertificate.
func (c *CertReloader) GetCertificate(*tls.ClientHelloInfo) (*tls.Certificate, error) {
	c.maybeReload()
	if kp := c.cur.Load(); kp != nil {
		return kp, nil
	}
	return nil, errors.New("no certificate loaded")
}
