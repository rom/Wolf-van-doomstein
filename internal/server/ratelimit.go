package server

import (
	"net"
	"net/http"
	"net/netip"
	"strings"
	"sync"
	"time"
)

// limiter is a per key token bucket rate limiter with idle entry cleanup.
type limiter struct {
	mu      sync.Mutex
	rate    float64 // tokens per second
	burst   float64
	buckets map[string]*bucket
	now     func() time.Time
	lastGC  time.Time
}

type bucket struct {
	tokens float64
	last   time.Time
}

// maxBuckets bounds the memory used under a flood of distinct clients.
const maxBuckets = 100_000

// newLimiter allows perMinute events per key and minute, with bursts of up
// to burst events. perMinute <= 0 disables limiting.
func newLimiter(perMinute, burst int) *limiter {
	if burst < 1 {
		burst = 1
	}
	return &limiter{
		rate:    float64(perMinute) / 60,
		burst:   float64(burst),
		buckets: map[string]*bucket{},
		now:     time.Now,
	}
}

// Allow takes one token for key and reports whether one was available.
func (l *limiter) Allow(key string) bool {
	if l == nil || l.rate <= 0 {
		return true
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()
	if now.Sub(l.lastGC) > time.Minute {
		for k, b := range l.buckets {
			if now.Sub(b.last) > 10*time.Minute {
				delete(l.buckets, k)
			}
		}
		l.lastGC = now
	}
	b, ok := l.buckets[key]
	if !ok {
		if len(l.buckets) >= maxBuckets {
			return false // refuse new clients rather than exhausting memory
		}
		b = &bucket{tokens: l.burst, last: now}
		l.buckets[key] = b
	}
	b.tokens += now.Sub(b.last).Seconds() * l.rate
	if b.tokens > l.burst {
		b.tokens = l.burst
	}
	b.last = now
	if b.tokens < 1 {
		return false
	}
	b.tokens--
	return true
}

// ipResolver determines the real client address of a request.
type ipResolver struct {
	trusted []netip.Prefix
}

func (r ipResolver) isTrusted(a netip.Addr) bool {
	a = a.Unmap()
	for _, p := range r.trusted {
		if p.Contains(a) {
			return true
		}
	}
	return false
}

// ClientIP returns the client address of req. Forwarding headers are only
// honoured when the direct peer is a trusted proxy. X-Forwarded-For is then
// read from right to left, skipping further trusted proxies; the first
// untrusted address is the client (entries further left can be forged by
// the client). X-Real-IP is used when X-Forwarded-For is absent.
func (r ipResolver) ClientIP(req *http.Request) string {
	peer := remoteAddr(req)
	if !peer.IsValid() {
		return req.RemoteAddr
	}
	if len(r.trusted) == 0 || !r.isTrusted(peer) {
		return peer.Unmap().String()
	}
	if xff := req.Header.Values("X-Forwarded-For"); len(xff) > 0 {
		parts := strings.Split(strings.Join(xff, ","), ",")
		client := peer
		for i := len(parts) - 1; i >= 0; i-- {
			a, err := netip.ParseAddr(strings.TrimSpace(parts[i]))
			if err != nil {
				break // garbage: stop at the last good hop
			}
			client = a
			if !r.isTrusted(a) {
				break
			}
		}
		return client.Unmap().String()
	}
	if xr := strings.TrimSpace(req.Header.Get("X-Real-IP")); xr != "" {
		if a, err := netip.ParseAddr(xr); err == nil {
			return a.Unmap().String()
		}
	}
	return peer.Unmap().String()
}

func remoteAddr(req *http.Request) netip.Addr {
	host, _, err := net.SplitHostPort(req.RemoteAddr)
	if err != nil {
		host = req.RemoteAddr
	}
	a, err := netip.ParseAddr(host)
	if err != nil {
		return netip.Addr{}
	}
	return a
}
