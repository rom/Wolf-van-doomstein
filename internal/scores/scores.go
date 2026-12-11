// Package scores keeps the persistent high score tables of Wolf van
// Doomstein: one table per difficulty, each holding the best N entries.
//
// The tables are stored as JSON in DATA_DIR/scores.json. Every change is
// written atomically (temporary file, fsync, rename, fsync of the
// directory), so a crash never leaves a truncated file behind.
package scores

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"
)

// Difficulties are the table names, easiest first.
var Difficulties = []string{"super-easy", "easy", "normal", "hard", "super-hard", "insane"}

// MaxLevel is the last level (the megaboss).
const MaxLevel = 40

// Plausibility limits.
const (
	// PointsPerLevel is the most points a level can plausibly yield at
	// difficulty multiplier 1.
	PointsPerLevel = 250_000
	// MaxScore is the absolute score ceiling.
	MaxScore = 50_000_000
	// MinSecondsPerLevel is the fastest a level can be cleared.
	MinSecondsPerLevel = 20
	// MaxTimeSec is the longest accepted play time (100 hours).
	MaxTimeSec = 100 * 3600
	// maxCounter bounds kills, secrets and xp.
	maxCounter = 10_000_000
)

// multipliers scale the per level score ceiling by difficulty.
var multipliers = map[string]float64{
	"super-easy": 0.5, "easy": 0.75, "normal": 1, "hard": 1.5, "super-hard": 2, "insane": 3,
}

// DefaultName replaces empty player names.
const DefaultName = "Anonymous"

// Entry is one high score.
type Entry struct {
	Name       string `json:"name"`
	Score      int64  `json:"score"`
	Level      int    `json:"level"`
	Difficulty string `json:"difficulty"`
	Kills      int64  `json:"kills"`
	Secrets    int64  `json:"secrets"`
	TimeSec    int64  `json:"timeSec"`
	XP         int64  `json:"xp"`
	Won        bool   `json:"won"`
	Date       string `json:"date"` // RFC 3339, UTC, set by the server
}

// ValidationError marks a submission that was rejected as invalid or
// implausible (as opposed to an I/O failure).
type ValidationError struct{ Msg string }

func (e *ValidationError) Error() string { return e.Msg }

func invalid(format string, a ...any) error {
	return &ValidationError{Msg: fmt.Sprintf(format, a...)}
}

// IsValidation reports whether err is a ValidationError.
func IsValidation(err error) bool {
	var v *ValidationError
	return errors.As(err, &v)
}

// Store is a concurrency safe, persistent set of high score tables.
type Store struct {
	mu      sync.RWMutex
	path    string
	keep    int
	maxName int
	tables  map[string][]Entry
	now     func() time.Time
}

// fileFormat is the on-disk representation.
type fileFormat struct {
	Version int                `json:"version"`
	Tables  map[string][]Entry `json:"tables"`
}

// Open loads the store from path (a missing file is an empty store). keep
// is the table size, maxName the maximum name length in characters.
func Open(path string, keep, maxName int) (*Store, error) {
	if keep < 1 {
		return nil, errors.New("scores: table size must be at least 1")
	}
	if maxName < 1 {
		return nil, errors.New("scores: maximum name length must be at least 1")
	}
	s := &Store{path: path, keep: keep, maxName: maxName, tables: map[string][]Entry{}, now: time.Now}
	for _, d := range Difficulties {
		s.tables[d] = []Entry{}
	}
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return s, nil
	}
	if err != nil {
		return nil, fmt.Errorf("scores: %w", err)
	}
	var f fileFormat
	if err := json.Unmarshal(b, &f); err != nil {
		return nil, fmt.Errorf("scores: %s is corrupt (%v); move it away to start with empty tables", path, err)
	}
	for d, list := range f.Tables {
		if _, ok := s.tables[d]; !ok {
			continue // unknown difficulty: dropped
		}
		var clean []Entry
		for _, e := range list {
			e.Difficulty = d
			e.Name = SanitizeName(e.Name, maxName)
			if e.Score < 0 {
				continue
			}
			clean = append(clean, e)
		}
		sortEntries(clean)
		if len(clean) > keep {
			clean = clean[:keep]
		}
		s.tables[d] = clean
	}
	return s, nil
}

// CheckWritable verifies that the store's directory accepts new files, so
// that permission problems show at startup rather than at the first high
// score.
func (s *Store) CheckWritable() error {
	probe := filepath.Join(filepath.Dir(s.path), ".write-test")
	if err := WriteFileAtomic(probe, []byte("ok\n"), 0o600); err != nil {
		return fmt.Errorf("scores: data directory not writable: %w", err)
	}
	return os.Remove(probe)
}

// Path returns the file the store persists to.
func (s *Store) Path() string { return s.path }

// Table returns a copy of the table of one difficulty (nil for an unknown
// difficulty).
func (s *Store) Table(difficulty string) []Entry {
	s.mu.RLock()
	defer s.mu.RUnlock()
	t, ok := s.tables[difficulty]
	if !ok {
		return nil
	}
	return slices.Clone(t)
}

// All returns the best N entries over all difficulties, best first.
func (s *Store) All() []Entry {
	s.mu.RLock()
	defer s.mu.RUnlock()
	var all []Entry
	for _, d := range Difficulties {
		all = append(all, s.tables[d]...)
	}
	sortEntries(all)
	if len(all) > s.keep {
		all = all[:s.keep]
	}
	return all
}

// Submit validates e, stamps it with the current date and inserts it into
// its difficulty's table. It returns the 1-based rank in that table (0 when
// the score did not make the table) and a copy of the updated table.
// Invalid submissions return a *ValidationError.
func (s *Store) Submit(e Entry) (rank int, table []Entry, err error) {
	if err := s.Check(&e); err != nil {
		return 0, nil, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	e.Date = s.now().UTC().Format(time.RFC3339)
	old := s.tables[e.Difficulty]

	// Position after every entry with a score >= ours: on ties the older
	// entry keeps its place.
	pos, _ := slices.BinarySearchFunc(old, e.Score, func(x Entry, score int64) int {
		if x.Score >= score {
			return -1
		}
		return 1
	})
	if pos >= s.keep {
		return 0, slices.Clone(old), nil
	}
	next := slices.Insert(slices.Clone(old), pos, e)
	if len(next) > s.keep {
		next = next[:s.keep]
	}
	s.tables[e.Difficulty] = next
	if err := s.saveLocked(); err != nil {
		s.tables[e.Difficulty] = old
		return 0, nil, err
	}
	return pos + 1, slices.Clone(next), nil
}

// Check sanitises the name of e and checks the submission for plausibility.
func (s *Store) Check(e *Entry) error {
	e.Name = SanitizeName(e.Name, s.maxName)
	e.Difficulty = strings.TrimSpace(e.Difficulty)
	mult, ok := multipliers[e.Difficulty]
	if !ok {
		return invalid("unknown difficulty %q (valid: %s)", e.Difficulty, strings.Join(Difficulties, ", "))
	}
	if e.Level < 1 || e.Level > MaxLevel {
		return invalid("level must be between 1 and %d", MaxLevel)
	}
	if e.Score < 0 {
		return invalid("score must not be negative")
	}
	if e.Score > MaxScore {
		return invalid("score exceeds the maximum of %d", MaxScore)
	}
	if limit := int64(float64(PointsPerLevel*e.Level) * mult); e.Score > limit {
		return invalid("score %d is implausible for level %d on %s (max %d)", e.Score, e.Level, e.Difficulty, limit)
	}
	for name, v := range map[string]int64{"kills": e.Kills, "secrets": e.Secrets, "xp": e.XP} {
		if v < 0 || v > maxCounter {
			return invalid("%s out of range", name)
		}
	}
	if e.TimeSec < 0 || e.TimeSec > MaxTimeSec {
		return invalid("timeSec out of range")
	}
	if minT := int64(MinSecondsPerLevel * (e.Level - 1)); e.TimeSec < minT {
		return invalid("reaching level %d takes at least %d seconds", e.Level, minT)
	}
	if e.Won && e.Level != MaxLevel {
		return invalid("won requires level %d", MaxLevel)
	}
	return nil
}

// sortEntries orders by score (descending), then by date (older first).
func sortEntries(list []Entry) {
	slices.SortStableFunc(list, func(a, b Entry) int {
		if c := cmp.Compare(b.Score, a.Score); c != 0 {
			return c
		}
		return cmp.Compare(a.Date, b.Date)
	})
}

// saveLocked writes the tables atomically. s.mu must be held.
func (s *Store) saveLocked() error {
	b, err := json.MarshalIndent(fileFormat{Version: 1, Tables: s.tables}, "", "  ")
	if err != nil {
		return err
	}
	return WriteFileAtomic(s.path, append(b, '\n'), 0o600)
}

// WriteFileAtomic replaces path with data: it writes a temporary file in the
// same directory (created with mode 0700 if missing), syncs it, renames it
// over path and syncs the directory.
func WriteFileAtomic(path string, data []byte, perm os.FileMode) (err error) {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, "."+filepath.Base(path)+".tmp-*")
	if err != nil {
		return err
	}
	tmp := f.Name()
	defer func() {
		if err != nil {
			f.Close()
			os.Remove(tmp)
		}
	}()
	if err = f.Chmod(perm); err != nil {
		return err
	}
	if _, err = f.Write(data); err != nil {
		return err
	}
	if err = f.Sync(); err != nil {
		return err
	}
	if err = f.Close(); err != nil {
		return err
	}
	if err = os.Rename(tmp, path); err != nil {
		return err
	}
	if d, derr := os.Open(dir); derr == nil {
		_ = d.Sync() // best effort: not every file system supports it
		d.Close()
	}
	return nil
}

// SanitizeName cleans a player name: control, format (including bidi
// overrides and zero width characters), private use and unassigned
// characters are removed, white space runs collapse to one space, the
// result is trimmed and cut to max characters. Empty names become
// DefaultName.
func SanitizeName(name string, max int) string {
	if !utf8.ValidString(name) {
		name = strings.ToValidUTF8(name, "")
	}
	var b strings.Builder
	space := false
	n := 0
	for _, r := range name {
		if unicode.IsSpace(r) {
			space = b.Len() > 0
			continue
		}
		if !unicode.IsGraphic(r) || unicode.Is(unicode.Cf, r) || unicode.Is(unicode.Co, r) ||
			unicode.Is(unicode.Mn, r) && n == 0 {
			continue
		}
		if space {
			if n+1 >= max {
				break
			}
			b.WriteByte(' ')
			n++
			space = false
		}
		if n >= max {
			break
		}
		b.WriteRune(r)
		n++
	}
	out := strings.TrimSpace(b.String())
	if out == "" {
		return DefaultName
	}
	return out
}
