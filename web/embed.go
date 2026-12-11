// Package web embeds the browser client of Wolf van Doomstein.
//
// The client lives in web/static and is compiled into the server binary, so
// a single static executable is all that needs to be deployed. During
// development the server can serve the directory from disk instead
// (-static-dir web/static).
package web

import (
	"embed"
	"io/fs"
)

// Static holds the client files below the "static" directory.
//
//go:embed all:static
var Static embed.FS

// FS returns the client files with "static/" stripped, so that index.html
// is at the root.
func FS() fs.FS {
	sub, err := fs.Sub(Static, "static")
	if err != nil {
		// fs.Sub only fails for invalid path names; "static" is valid.
		panic(err)
	}
	return sub
}
