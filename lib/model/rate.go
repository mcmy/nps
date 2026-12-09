package model

import (
	"bytes"
	"encoding/json"
	"math"
	"sync"

	"github.com/djylb/nps/lib/rate"
)

// IsRateOnlyEdit compares saved settings independently of observations,
// counters and the runtime objects owned by a running listener.
func (t *Tunnel) IsRateOnlyEdit(other *Tunnel) bool {
	a, b := t.Clone(), other.Clone()
	if a.Client != b.Client || a.Routes != b.Routes {
		return false
	}
	config := func(c *Tunnel) *Tunnel {
		c.UploadLimit, c.DownloadLimit, c.CombinedRateLimit, c.LinkRateLimit = 0, 0, 0, 0
		c.Client = nil
		c.IsHttp, c.RunStatus, c.NowConn = false, false, 0
		c.TargetType = NormalizeTargetType(c.TargetType)
		health := c.HealthCheck()
		c.HealthConfig = &health
		if c.Flow != nil {
			c.Flow = &Flow{FlowLimit: c.Flow.FlowLimit, TimeLimit: c.Flow.TimeLimit}
		}
		if c.UserAuth != nil && c.UserAuth.Content == "" && len(c.UserAuth.AccountMap) == 0 {
			c.UserAuth = nil
		}
		return c
	}
	left, err := json.Marshal(config(a))
	if err != nil {
		return false
	}
	right, err := json.Marshal(config(b))
	return err == nil && bytes.Equal(left, right)
}

// RateLimits stores per-entry limits in KiB/s. Runtime buckets are never persisted.
// Upload runs from visitors to the backend; download runs in the other direction.
type RateLimits struct {
	UploadLimit       int
	DownloadLimit     int
	CombinedRateLimit int `json:",omitempty"`
	rateMu            sync.Mutex
	runtimeRate       *rate.Directional
}

func limitBytes(k int) int64 {
	if k <= 0 {
		return 0
	}
	if uint64(k) > uint64(math.MaxInt64/1024) {
		return math.MaxInt64
	}
	return int64(k) * 1024
}

// ConfiguredRateBytes returns the directional rate ceilings in bytes/s.
func (r *RateLimits) ConfiguredRateBytes() (up, down int64) {
	r.rateMu.Lock()
	defer r.rateMu.Unlock()
	return limitBytes(r.UploadLimit), limitBytes(r.DownloadLimit)
}

// IngressScope identifies the tunnel or its source host in NPC's rate config.
func (t *Tunnel) IngressScope() uint64 {
	if t.hostRateScope != 0 {
		return t.hostRateScope
	}
	if t.Id <= 0 || uint64(t.Id) >= 1<<59 {
		return 1
	}
	return uint64(t.Id) << 1
}

func HostIngressScope(id int) uint64 {
	if id <= 0 || uint64(id) >= 1<<59 {
		return 1
	}
	return uint64(id)<<1 | 1
}

// CombinedRate returns the configured shared ceiling in KiB/s.
func (r *RateLimits) CombinedRate() int {
	r.rateMu.Lock()
	defer r.rateMu.Unlock()
	return r.CombinedRateLimit
}

// RateLimiter returns the shared buckets, initializing loaded configuration lazily.
func (r *RateLimits) RateLimiter() *rate.Directional {
	r.rateMu.Lock()
	defer r.rateMu.Unlock()
	if r.runtimeRate == nil {
		r.runtimeRate = new(rate.Directional)
		r.applyLimitsLocked()
	}
	return r.runtimeRate
}

// SetRateLimits applies configuration to existing connections as well as new ones.
func (r *RateLimits) SetRateLimits(upload, download int) {
	r.rateMu.Lock()
	defer r.rateMu.Unlock()
	r.UploadLimit, r.DownloadLimit = max(upload, 0), max(download, 0)
	r.applyLimitsLocked()
}

// SetCombinedRateLimits sets the entry's total and directional ceilings.
func (r *RateLimits) SetCombinedRateLimits(upload, download, combined int) {
	r.rateMu.Lock()
	defer r.rateMu.Unlock()
	r.UploadLimit, r.DownloadLimit, r.CombinedRateLimit = max(upload, 0), max(download, 0), max(combined, 0)
	r.applyLimitsLocked()
}

func (r *RateLimits) applyLimitsLocked() {
	if r.runtimeRate != nil {
		r.runtimeRate.SetCombinedLimits(limitBytes(r.UploadLimit), limitBytes(r.DownloadLimit), limitBytes(r.CombinedRateLimit))
	}
}

// ClearUploadLimit removes only the upload limit.
func (r *RateLimits) ClearUploadLimit() {
	r.rateMu.Lock()
	defer r.rateMu.Unlock()
	r.UploadLimit = 0
	r.applyLimitsLocked()
}

// ClearDownloadLimit removes only the download limit.
func (r *RateLimits) ClearDownloadLimit() {
	r.rateMu.Lock()
	defer r.rateMu.Unlock()
	r.DownloadLimit = 0
	r.applyLimitsLocked()
}

// CurrentRates returns measured upload and download speeds in bytes per second.
func (r *RateLimits) CurrentRates() (int64, int64) {
	r.rateMu.Lock()
	d := r.runtimeRate
	r.rateMu.Unlock()
	if d == nil {
		return 0, 0
	}
	return d.Throughput()
}

// copyConfig makes an independent editable configuration, without copying locks.
func (r *RateLimits) copyConfig() RateLimits {
	r.rateMu.Lock()
	defer r.rateMu.Unlock()
	return RateLimits{UploadLimit: r.UploadLimit, DownloadLimit: r.DownloadLimit, CombinedRateLimit: r.CombinedRateLimit}
}

// shared lets a host's derived TCP tasks use the same buckets and speed meter.
func (r *RateLimits) shared() RateLimits {
	d := r.RateLimiter()
	r.rateMu.Lock()
	defer r.rateMu.Unlock()
	return RateLimits{UploadLimit: r.UploadLimit, DownloadLimit: r.DownloadLimit, CombinedRateLimit: r.CombinedRateLimit, runtimeRate: d}
}

// adopt keeps active connections on the same buckets when an edited task replaces
// the stored object. Call only after validation has accepted the edit.
func (r *RateLimits) adopt(old *RateLimits) {
	d := old.RateLimiter()
	r.rateMu.Lock()
	defer r.rateMu.Unlock()
	r.runtimeRate = d
	r.applyLimitsLocked()
}

// connectionCount reads the library group without allocating state for idle rows.
func (r *RateLimits) connectionCount() int32 {
	r.rateMu.Lock()
	d := r.runtimeRate
	r.rateMu.Unlock()
	if d == nil {
		return 0
	}
	return int32(d.Group(nil).Conns())
}

// SetGlobalMaxConn updates admission without disconnecting existing transfers.
func SetGlobalMaxConn(limit int) { rate.RootGroup().SetMaxConns(int64(limit)) }

// GlobalConnections reports active forwarding slots and their configured limit.
func GlobalConnections() (active, limit int64) {
	g := rate.RootGroup()
	return g.Conns(), g.MaxConns()
}
