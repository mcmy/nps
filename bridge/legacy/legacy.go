// Package legacy is nps's one door to the wire protocol that released npc
// speak: it alone turns protocol messages into nps's own types. The rest of
// nps knows the protocol only through what this package exports, so a future
// protocol is a second package beside it. It goes when the last client that
// speaks this protocol does.
package legacy

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"strings"
	"time"

	"github.com/djylb/nps/internal/tunnelwire"
	"github.com/djylb/nps/internal/tunnelwire/control"
	"github.com/djylb/nps/internal/tunnelwire/mux"
	"github.com/djylb/nps/lib/conn"
	"github.com/djylb/nps/lib/model"
	"github.com/djylb/slogx"
)

// Some released clients published one symmetric per-direction entry rate.
// Accept it on input without adding a field to this version's wire messages.
type entryRates struct {
	RateLimit     *int
	UploadLimit   *int
	DownloadLimit *int
}

func readEntry(r io.Reader, dst any) (entryRates, error) {
	var raw json.RawMessage
	var rates entryRates
	if err := control.Read(r, &raw); err != nil {
		return rates, err
	}
	if len(raw) == 0 {
		return rates, nil
	}
	// Like control.Read, ignore a field the peer sent with an older type.
	if err := json.Unmarshal(raw, dst); err != nil {
		if _, ok := errors.AsType[*json.UnmarshalTypeError](err); !ok {
			return rates, err
		}
	}
	_ = json.Unmarshal(raw, &rates)
	return rates, nil
}

func (r entryRates) apply(target *model.RateLimits) {
	if r.RateLimit == nil {
		return
	}
	upload, download := *r.RateLimit, *r.RateLimit
	if r.UploadLimit != nil {
		upload = *r.UploadLimit
	}
	if r.DownloadLimit != nil {
		download = *r.DownloadLimit
	}
	target.SetRateLimits(upload, download)
}

var log = slogx.Module("bridge")

// muxLogger carries the mux package's printf-style lines; their text goes
// into the detail field, since the mux has no structured fields to give.
type muxLogger struct{}

func (muxLogger) Println(v ...any) { log.Debug("mux", "detail", fmt.Sprint(v...)) }
func (muxLogger) Printf(format string, v ...any) {
	log.Debug("mux", "detail", fmt.Sprintf(format, v...))
}
func (muxLogger) Warn(format string, v ...any) { muxLine(slog.LevelWarn, fmt.Sprintf(format, v...)) }
func (muxLogger) Error(format string, v ...any) {
	muxLine(slog.LevelError, fmt.Sprintf(format, v...))
}

// muxLine writes a warning or error of the mux; one that only says the peer
// went away, as every disconnect does, is debug.
func muxLine(level slog.Level, detail string) {
	for _, s := range []string{"EOF", "use of closed", "connection reset", "broken pipe", "closed pipe"} {
		if strings.Contains(detail, s) {
			level = slog.LevelDebug
			break
		}
	}
	log.Log(context.Background(), level, "mux", "detail", detail)
}

func init() { mux.SetLogger(muxLogger{}) }

// Carrier is a connection to a peer carrying many streams.
type Carrier = tunnelwire.Carrier

// NewTunnel returns the carrier of a connection that a peer with caps gave
// work chan or vstr: the QUIC connection itself where it speaks that, otherwise
// a mux over c. The carrier owns c's connection.
func NewTunnel(c *conn.Conn, connType string, caps Caps, disconnectTime int, initiator bool) Carrier {
	if caps.NativeQUIC {
		//noinspection GoResourceLeak
		if qc, ok := conn.CarrierOf(c.Conn); ok {
			return qc
		}
	}
	return NewMuxCarrier(c.Conn, connType, disconnectTime, initiator)
}

// NewMuxCarrier returns a mux over c.
func NewMuxCarrier(c net.Conn, connType string, disconnectTime int, initiator bool) Carrier {
	return mux.NewMux(c, connType, disconnectTime, initiator)
}

// SetPingInterval sets how often muxes check their peer.
func SetPingInterval(d time.Duration) { mux.PingInterval = d }
