//go:build !linux

package sandbox

import "errors"

// Apply is a no-op outside Linux; it only logs a warning (or fails when
// opts.Strict is set and a mechanism was requested).
func Apply(opts Options) (Report, error) {
	requested := opts.Landlock || opts.Seccomp || opts.NoNewPrivs || opts.DropCaps
	if requested && opts.Strict {
		return Report{}, errors.New("sandbox: not supported on this operating system")
	}
	if requested && opts.Log != nil {
		opts.Log.Warn("sandbox: not supported on this operating system")
	}
	return Report{}, nil
}

// LandlockABI always returns 0 outside Linux.
func LandlockABI() int { return 0 }

// LookupIDs is not supported outside Linux.
func LookupIDs(name, group string) (uid, gid int, err error) {
	return 0, 0, errors.New("user switching is only supported on Linux")
}
