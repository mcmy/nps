package rate

import (
	"sync"
	"time"

	"github.com/djylb/byterate"
)

// Directional shares independent visitor-to-backend and backend-to-visitor
// buckets across all connections belonging to one tunnel or domain entry.
type Directional struct {
	group           byterate.Group
	upload          byterate.Rate
	download        byterate.Rate
	combined        byterate.Rate
	groupOnce       sync.Once
	parentMu        sync.Mutex
	limitMu         sync.Mutex
	pinned          bool
	uploadPackets   packetGate
	combinedPackets packetGate
}

// SetLimits updates both byte-per-second limits without replacing the buckets.
func (d *Directional) SetLimits(upload, download int64) {
	g := d.Group(nil)
	d.limitMu.Lock()
	defer d.limitMu.Unlock()
	d.setLimitsLocked(g, upload, download, d.combined.Limit())
}

// SetCombinedLimits changes the shared budget and the optional directional ceilings.
func (d *Directional) SetCombinedLimits(upload, download, combined int64) {
	g := d.Group(nil)
	d.limitMu.Lock()
	defer d.limitMu.Unlock()
	d.setLimitsLocked(g, upload, download, combined)
}

func (d *Directional) setLimitsLocked(g *byterate.Group, upload, download, combined int64) {
	wasUpload, wasDownload, wasCombined := d.upload.Limit() > 0, d.download.Limit() > 0, d.combined.Limit() > 0
	if d.upload.Limit() != max(upload, 0) {
		d.upload.Reset(upload)
		d.uploadPackets.reset(upload)
	}
	if d.download.Limit() != max(download, 0) {
		d.download.Reset(download)
	}
	if d.combined.Limit() != max(combined, 0) {
		d.combined.Reset(combined)
		// Leave room for ordinary MTU-sized bursts even at low rates. A
		// full-sized packet can otherwise consume the whole 20 ms ingress
		// allowance and block a small packet that arrives right after it.
		d.combinedPackets.resetWithMinBurst(combined, 1500)
	}
	if wasUpload != (upload > 0) || wasDownload != (download > 0) || wasCombined != (combined > 0) {
		d.applyLimits(g)
	}
}

func (d *Directional) applyLimits(g *byterate.Group) {
	shared := activeLimiter(&d.combined)
	g.SetLimiters(
		byterate.NewHierarchy(activeLimiter(&d.download), shared),
		byterate.NewHierarchy(activeLimiter(&d.upload), shared),
	)
}

// Throughput returns current upload and download speeds in bytes per second.
func (d *Directional) Throughput() (int64, int64) {
	download, upload := d.Group(nil).Traffic().Throughput()
	return upload, download
}

// Group is the tunnel/domain level. A nil parent keeps its current ancestry.
func (d *Directional) Group(parent *byterate.Group) *byterate.Group {
	d.groupOnce.Do(func() {
		d.upload.SetFair(true)
		d.download.SetFair(true)
		d.combined.SetFair(true)
		// Bound re-entry after an idle period so independent entries can
		// share a narrow physical link without a multi-second burst.
		d.combined.SetBurst(100 * time.Millisecond)
		d.applyLimits(&d.group)
		d.group.Traffic().SampleEverySecond()
	})
	if parent != nil && parent != &d.group {
		d.parentMu.Lock()
		d.pinned = true
		if d.group.Parent() != parent {
			_ = d.group.SetParent(parent)
		}
		d.parentMu.Unlock()
	}
	return &d.group
}

// connectionGroup fills in ancestry for standalone wrappers. A model's explicit
// Group binding wins, so a cached dial with an old client cannot undo an edit.
func (d *Directional) connectionGroup(parent *byterate.Group) *byterate.Group {
	g := d.Group(nil)
	d.parentMu.Lock()
	defer d.parentMu.Unlock()
	if !d.pinned && parent != g && g.Parent() != parent {
		_ = g.SetParent(parent)
	}
	return g
}
