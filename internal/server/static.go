package server

import (
	"io/fs"
	"net/http"
	"path"
	"strings"
)

// contentTypes maps file extensions to MIME types. The table is built in
// so that responses do not depend on the host's /etc/mime.types (which the
// sandbox hides anyway) and JavaScript modules always get a type browsers
// accept.
var contentTypes = map[string]string{
	".html":        "text/html; charset=utf-8",
	".htm":         "text/html; charset=utf-8",
	".js":          "text/javascript; charset=utf-8",
	".mjs":         "text/javascript; charset=utf-8",
	".css":         "text/css; charset=utf-8",
	".json":        "application/json; charset=utf-8",
	".map":         "application/json; charset=utf-8",
	".webmanifest": "application/manifest+json; charset=utf-8",
	".txt":         "text/plain; charset=utf-8",
	".md":          "text/plain; charset=utf-8",
	".svg":         "image/svg+xml",
	".png":         "image/png",
	".jpg":         "image/jpeg",
	".jpeg":        "image/jpeg",
	".gif":         "image/gif",
	".webp":        "image/webp",
	".avif":        "image/avif",
	".ico":         "image/x-icon",
	".bmp":         "image/bmp",
	".woff":        "font/woff",
	".woff2":       "font/woff2",
	".ttf":         "font/ttf",
	".otf":         "font/otf",
	".wasm":        "application/wasm",
	".ogg":         "audio/ogg",
	".oga":         "audio/ogg",
	".opus":        "audio/ogg",
	".mp3":         "audio/mpeg",
	".wav":         "audio/wav",
	".flac":        "audio/flac",
	".m4a":         "audio/mp4",
	".mid":         "audio/midi",
	".midi":        "audio/midi",
	".mp4":         "video/mp4",
	".webm":        "video/webm",
	".bin":         "application/octet-stream",
	".dat":         "application/octet-stream",
}

// ContentType returns the MIME type for a file name ("" if unknown).
func ContentType(name string) string {
	return contentTypes[strings.ToLower(path.Ext(name))]
}

// staticHandler serves the browser client. index.html is never cached
// without revalidation; other assets may be cached for a few minutes.
// Directory listings are never produced.
func (s *Server) staticHandler() http.Handler {
	files := http.FileServerFS(s.static)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		p := path.Clean("/" + r.URL.Path)
		name := strings.TrimPrefix(p, "/")
		if p == "/" {
			name = "index.html"
		} else if strings.HasSuffix(r.URL.Path, "/") || hasHiddenSegment(name) {
			http.NotFound(w, r)
			return
		}
		st, err := fs.Stat(s.static, name)
		if err != nil || st.IsDir() {
			http.NotFound(w, r)
			return
		}
		if path.Base(name) == "index.html" {
			w.Header().Set("Cache-Control", "no-cache")
		} else {
			w.Header().Set("Cache-Control", "public, max-age=300")
		}
		if ct := ContentType(name); ct != "" {
			w.Header().Set("Content-Type", ct)
		}
		if p == "/index.html" {
			// FileServer redirects /index.html to /; serve it directly.
			r2 := r.Clone(r.Context())
			r2.URL.Path = "/"
			files.ServeHTTP(w, r2)
			return
		}
		files.ServeHTTP(w, r)
	})
}

// hasHiddenSegment reports whether a path has a component starting with a
// dot (".git", ".env", editor swap files of a -static-dir).
func hasHiddenSegment(name string) bool {
	for _, seg := range strings.Split(name, "/") {
		if strings.HasPrefix(seg, ".") {
			return true
		}
	}
	return false
}
