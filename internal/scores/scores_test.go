package scores

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

func newStore(t *testing.T, keep int) *Store {
	t.Helper()
	s, err := Open(filepath.Join(t.TempDir(), "data", "scores.json"), keep, 16)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func entry(name string, score int64, diff string) Entry {
	return Entry{Name: name, Score: score, Level: 10, Difficulty: diff, TimeSec: 600, Kills: 50}
}

func TestSubmitRankAndTrim(t *testing.T) {
	s := newStore(t, 3)
	for i, sc := range []int64{100, 300, 200} {
		rank, _, err := s.Submit(entry(fmt.Sprint("p", i), sc, "normal"))
		if err != nil {
			t.Fatal(err)
		}
		if want := []int{1, 1, 2}[i]; rank != want {
			t.Errorf("submission %d: rank %d, want %d", i, rank, want)
		}
	}
	// tie with 200: older entry keeps the better rank
	rank, table, err := s.Submit(entry("tie", 200, "normal"))
	if err != nil || rank != 3 || len(table) != 3 || table[2].Name != "tie" {
		t.Fatalf("tie: rank %d table %+v err %v", rank, table, err)
	}
	// too low to place
	rank, table, err = s.Submit(entry("low", 50, "normal"))
	if err != nil || rank != 0 || len(table) != 3 {
		t.Fatalf("low: rank %d err %v", rank, err)
	}
	if got := s.Table("normal"); got[0].Score != 300 || got[0].Date == "" {
		t.Fatalf("table %+v", got)
	}
	if s.Table("nope") != nil {
		t.Fatal("unknown difficulty must give nil")
	}
}

func TestPersistence(t *testing.T) {
	s := newStore(t, 10)
	if _, _, err := s.Submit(entry("Alice", 1000, "hard")); err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.Submit(entry("Bob", 2000, "easy")); err != nil {
		t.Fatal(err)
	}
	st, err := os.Stat(s.Path())
	if err != nil {
		t.Fatal(err)
	}
	if st.Mode().Perm() != 0o600 {
		t.Errorf("file mode %v", st.Mode().Perm())
	}
	if dst, _ := os.Stat(filepath.Dir(s.Path())); dst.Mode().Perm() != 0o700 {
		t.Errorf("dir mode %v", dst.Mode().Perm())
	}
	s2, err := Open(s.Path(), 10, 16)
	if err != nil {
		t.Fatal(err)
	}
	all := s2.All()
	if len(all) != 2 || all[0].Name != "Bob" || all[0].Difficulty != "easy" || all[1].Difficulty != "hard" {
		t.Fatalf("reloaded %+v", all)
	}
	// no temporary files left behind
	files, _ := os.ReadDir(filepath.Dir(s.Path()))
	if len(files) != 1 {
		t.Fatalf("stray files: %v", files)
	}
}

func TestCorruptFile(t *testing.T) {
	p := filepath.Join(t.TempDir(), "scores.json")
	os.WriteFile(p, []byte("{not json"), 0o600)
	if _, err := Open(p, 10, 16); err == nil {
		t.Fatal("corrupt file accepted")
	}
}

func TestAllMergesAndLimits(t *testing.T) {
	s := newStore(t, 2)
	for i, d := range Difficulties {
		if _, _, err := s.Submit(entry("x", int64(1000*(i+1)), d)); err != nil {
			t.Fatal(err)
		}
	}
	all := s.All()
	if len(all) != 2 || all[0].Difficulty != "insane" || all[1].Difficulty != "super-hard" {
		t.Fatalf("%+v", all)
	}
}

func TestPlausibility(t *testing.T) {
	s := newStore(t, 10)
	ok := entry("ok", 250_000*10, "normal")
	if err := s.Check(&ok); err != nil {
		t.Fatalf("valid entry rejected: %v", err)
	}
	insane := entry("i", 250_000*10*3, "insane")
	if err := s.Check(&insane); err != nil {
		t.Fatalf("insane max rejected: %v", err)
	}
	bad := map[string]Entry{
		"score too high":   entry("x", 250_000*10+1, "normal"),
		"super-easy limit": entry("x", 250_000*10/2+1, "super-easy"),
		"absolute max":     {Name: "x", Score: MaxScore + 1, Level: 40, Difficulty: "insane", TimeSec: 99999},
		"negative":         entry("x", -1, "normal"),
		"difficulty":       entry("x", 1, "nightmare"),
		"level 0":          {Name: "x", Score: 1, Level: 0, Difficulty: "easy"},
		"level 41":         {Name: "x", Score: 1, Level: 41, Difficulty: "easy", TimeSec: 99999},
		"too fast":         {Name: "x", Score: 1, Level: 10, Difficulty: "easy", TimeSec: 179},
		"won early":        {Name: "x", Score: 1, Level: 39, Difficulty: "easy", TimeSec: 9999, Won: true},
		"kills":            {Name: "x", Score: 1, Level: 1, Difficulty: "easy", Kills: -3},
	}
	for name, e := range bad {
		if _, _, err := s.Submit(e); err == nil || !IsValidation(err) {
			t.Errorf("%s: accepted or wrong error: %v", name, err)
		}
	}
	won := Entry{Name: "w", Score: 1_000_000, Level: 40, Difficulty: "normal", TimeSec: 20 * 39, Won: true}
	if err := s.Check(&won); err != nil {
		t.Errorf("winning entry rejected: %v", err)
	}
}

func TestSanitizeName(t *testing.T) {
	cases := map[string]string{
		"  Alice  ":                   "Alice",
		"":                            DefaultName,
		"   \t\n":                     DefaultName,
		"Bob\x00\x07":                 "Bob",
		"a   b\t\tc":                  "a b c",
		"‮evil‬":                      "evil",
		"zero​width":                  "zerowidth",
		"abcdefghijklmnopqrstuvwxyz":  "abcdefghijklmnop",
		"Ünïcödé 名前":                  "Ünïcödé 名前",
		"\xff\xfeok":                  "ok",
		"fifteen-chars-x y":           "fifteen-chars-x",
		"́combining":                  "combining",
		"<script>alert(1)</script>":   "<script>alert(1)",
		"tab nbsp":                    "tab nbsp",
		"\U000E0041tag\U000F0000priv": "tagpriv",
	}
	for in, want := range cases {
		if got := SanitizeName(in, 16); got != want {
			t.Errorf("SanitizeName(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestConcurrentSubmit(t *testing.T) {
	s := newStore(t, 10)
	var wg sync.WaitGroup
	for i := 0; i < 50; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			if _, _, err := s.Submit(entry(fmt.Sprint("p", i), int64(i*10), Difficulties[i%len(Difficulties)])); err != nil {
				t.Error(err)
			}
			_ = s.All()
		}(i)
	}
	wg.Wait()
	b, err := os.ReadFile(s.Path())
	if err != nil {
		t.Fatal(err)
	}
	var f fileFormat
	if err := json.Unmarshal(b, &f); err != nil {
		t.Fatal(err)
	}
	total := 0
	for _, tbl := range f.Tables {
		total += len(tbl)
	}
	if total != 50 {
		t.Fatalf("persisted %d entries, want 50", total)
	}
}

func TestDateIsServerSet(t *testing.T) {
	s := newStore(t, 10)
	s.now = func() time.Time { return time.Date(2026, 1, 2, 3, 4, 5, 0, time.FixedZone("x", 3600)) }
	e := entry("d", 1, "easy")
	e.Date = "1999-01-01T00:00:00Z"
	_, table, err := s.Submit(e)
	if err != nil {
		t.Fatal(err)
	}
	if table[0].Date != "2026-01-02T02:04:05Z" {
		t.Fatalf("date %s", table[0].Date)
	}
}
