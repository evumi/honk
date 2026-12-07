package api

import (
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"golang.org/x/time/rate"

	"github.com/evumi/honk/gateway/internal/widget"
)

func (s *Server) allowInspect(r *http.Request) bool {
	ip := s.clientIP(r)
	s.inspectMu.Lock()
	defer s.inspectMu.Unlock()
	return bucket(s.inspectors, ip, rate.Every(time.Second/4), 20).Allow()
}

type inspectReq struct {
	HTML string `json:"html"`
}

type inspectResp struct {
	Valid         bool     `json:"valid"`
	Error         string   `json:"error,omitempty"`
	HTML          string   `json:"html"`
	InputSize     int      `json:"input_size"`
	Raw           int      `json:"raw_size"`
	Compressed    int      `json:"compressed_size"`
	MaxRaw        int      `json:"max_raw"`
	MaxCompressed int      `json:"max_compressed"`
	Removed       []string `json:"removed"`
}

// inspectWidget runs the card whitelist and reports the cleaned HTML, raw and
// zlib-compressed sizes, and anything stripped. Used by the /docs Card
// Playground without requiring a bot token.
func (s *Server) inspectWidget(w http.ResponseWriter, r *http.Request) {
	if !s.allowInspect(r) {
		s.fail(w, r, apiError{http.StatusTooManyRequests, "Too Many Requests"})
		return
	}
	var in inspectReq
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			s.fail(w, r, apiError{http.StatusRequestEntityTooLarge, "Request Entity Too Large"})
			return
		}
		s.fail(w, r, badRequest("invalid JSON body"))
		return
	}
	rp, err := widget.Inspect(in.HTML)
	res := inspectResp{
		Valid:         err == nil,
		HTML:          rp.HTML,
		InputSize:     rp.InputSize,
		Raw:           rp.Raw,
		Compressed:    rp.Compressed,
		MaxRaw:        widget.MaxRaw,
		MaxCompressed: widget.MaxCompressed,
		Removed:       rp.Removed,
	}
	if res.Removed == nil {
		res.Removed = []string{}
	}
	if err != nil {
		res.Error = err.Error()
	}
	ok(w, res)
}
