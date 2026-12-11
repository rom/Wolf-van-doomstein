package server

import (
	"encoding/json"
	"errors"
	"mime"
	"net/http"
	"net/url"
	"strings"

	"github.com/rom/Wolf-van-doomstein/internal/config"
	"github.com/rom/Wolf-van-doomstein/internal/scores"
)

// clientConfig is the answer of GET /api/config.
type clientConfig struct {
	Title             string   `json:"title"`
	Version           string   `json:"version"`
	DefaultDifficulty string   `json:"defaultDifficulty"`
	StartLevel        int      `json:"startLevel"`
	Music             bool     `json:"music"`
	SFX               bool     `json:"sfx"`
	DefaultTheme      string   `json:"defaultTheme"`
	UnlockAllLevels   bool     `json:"unlockAllLevels"`
	Highscores        bool     `json:"highscores"` // submitting scores is enabled
	MaxNameLength     int      `json:"maxNameLength"`
	MaxScoresPerTable int      `json:"maxScoresPerTable"`
	MaxLevel          int      `json:"maxLevel"`
	Difficulties      []string `json:"difficulties"`
}

func (s *Server) handleConfig(w http.ResponseWriter, r *http.Request) {
	c := s.cfg
	writeJSON(w, http.StatusOK, clientConfig{
		Title: c.Title, Version: s.version, DefaultDifficulty: c.DefaultDifficulty,
		StartLevel: c.StartLevel, Music: c.Music, SFX: c.SFX, DefaultTheme: c.DefaultTheme,
		UnlockAllLevels: c.UnlockAllLevels, Highscores: c.AllowScoreSubmit,
		MaxNameLength: c.MaxNameLength, MaxScoresPerTable: c.MaxScoresPerTable,
		MaxLevel: config.MaxLevel, Difficulties: config.Difficulties,
	})
}

// scoresResponse is the answer of GET /api/scores.
type scoresResponse struct {
	Difficulty string         `json:"difficulty"`
	Scores     []scores.Entry `json:"scores"`
}

func (s *Server) handleScores(w http.ResponseWriter, r *http.Request) {
	d := strings.TrimSpace(r.URL.Query().Get("difficulty"))
	if d == "" {
		d = "all"
	}
	var list []scores.Entry
	if d == "all" {
		list = s.store.All()
	} else if config.IsDifficulty(d) {
		list = s.store.Table(d)
	} else {
		writeError(w, http.StatusBadRequest, "unknown difficulty; use all or one of "+strings.Join(config.Difficulties, ", "))
		return
	}
	if list == nil {
		list = []scores.Entry{}
	}
	writeJSON(w, http.StatusOK, scoresResponse{Difficulty: d, Scores: list})
}

// submission is the body of POST /api/scores. Unknown fields are ignored
// so that newer clients keep working with older servers.
type submission struct {
	Name       string `json:"name"`
	Score      int64  `json:"score"`
	Level      int    `json:"level"`
	Difficulty string `json:"difficulty"`
	Kills      int64  `json:"kills"`
	Secrets    int64  `json:"secrets"`
	TimeSec    int64  `json:"timeSec"`
	XP         int64  `json:"xp"`
	Won        bool   `json:"won"`
}

// submitResponse is the answer of POST /api/scores.
type submitResponse struct {
	Accepted   bool           `json:"accepted"` // the score entered the table
	Rank       int            `json:"rank"`     // 1-based, 0 = not placed
	Difficulty string         `json:"difficulty"`
	Scores     []scores.Entry `json:"scores"` // the difficulty's table
}

func (s *Server) handleSubmit(w http.ResponseWriter, r *http.Request) {
	if !s.cfg.AllowScoreSubmit {
		writeError(w, http.StatusForbidden, "high score submission is disabled")
		return
	}
	if !sameOrigin(r) {
		writeError(w, http.StatusForbidden, "cross-origin request refused")
		return
	}
	if !s.submit.Allow(s.ips.ClientIP(r)) {
		w.Header().Set("Retry-After", "60")
		writeError(w, http.StatusTooManyRequests, "too many score submissions; try again in a minute")
		return
	}
	if mt, _, err := mime.ParseMediaType(r.Header.Get("Content-Type")); err != nil || mt != "application/json" {
		writeError(w, http.StatusUnsupportedMediaType, "Content-Type must be application/json")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, s.cfg.MaxBodyBytes)
	var in submission
	dec := json.NewDecoder(r.Body)
	if err := dec.Decode(&in); err != nil {
		var mbe *http.MaxBytesError
		if errors.As(err, &mbe) {
			writeError(w, http.StatusRequestEntityTooLarge, "request body too large")
			return
		}
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return
	}
	if dec.More() {
		writeError(w, http.StatusBadRequest, "invalid JSON body: trailing data")
		return
	}
	rank, table, err := s.store.Submit(scores.Entry{
		Name: in.Name, Score: in.Score, Level: in.Level, Difficulty: in.Difficulty,
		Kills: in.Kills, Secrets: in.Secrets, TimeSec: in.TimeSec, XP: in.XP, Won: in.Won,
	})
	if err != nil {
		if scores.IsValidation(err) {
			s.log.Info("score rejected", "ip", s.ips.ClientIP(r), "reason", err.Error())
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		s.log.Error("saving high scores failed", "err", err)
		writeError(w, http.StatusInternalServerError, "could not save the score")
		return
	}
	if rank > 0 {
		e := table[rank-1]
		s.log.Info("new high score", "name", e.Name, "score", e.Score, "difficulty", e.Difficulty,
			"level", e.Level, "rank", rank, "ip", s.ips.ClientIP(r))
	}
	writeJSON(w, http.StatusOK, submitResponse{
		Accepted: rank > 0, Rank: rank, Difficulty: strings.TrimSpace(in.Difficulty), Scores: table,
	})
}

// sameOrigin rejects cross-site writes. When the browser sends an Origin
// header its host[:port] must equal the Host header (the scheme is not
// compared, so TLS terminating proxies work). Sec-Fetch-Site, when present,
// must not be cross-site. Requests without either header (curl, old
// browsers) are allowed: they cannot be forged by a web page.
func sameOrigin(r *http.Request) bool {
	if sfs := r.Header.Get("Sec-Fetch-Site"); sfs == "cross-site" || sfs == "same-site" {
		return false
	}
	o := r.Header.Get("Origin")
	if o == "" {
		return true
	}
	u, err := url.Parse(o)
	if err != nil || u.Host == "" {
		return false // includes "null" (sandboxed frames, file:// pages)
	}
	return strings.EqualFold(stripDefaultPort(u.Host), stripDefaultPort(r.Host))
}

func stripDefaultPort(h string) string {
	if strings.HasSuffix(h, ":80") {
		return strings.TrimSuffix(h, ":80")
	}
	return strings.TrimSuffix(h, ":443")
}

// --- helpers -----------------------------------------------------------------

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, code int, msg string) {
	writeJSON(w, code, map[string]string{"error": msg})
}
