package file

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"time"

	"github.com/djylb/cfgfile"
	"github.com/go-webauthn/webauthn/webauthn"
)

// PasskeyBinding identifies the account and the client scope at enrollment.
// Account credentials are represented by a keyed fingerprint.
type PasskeyBinding struct {
	Username    string `json:"username"`
	Admin       bool   `json:"admin,omitempty"`
	ClientIDs   []int  `json:"client_ids,omitempty"`
	LoginMode   string `json:"login_mode"`
	Fingerprint []byte `json:"fingerprint"`
}

type PasskeyRecord struct {
	Binding    PasskeyBinding      `json:"binding"`
	Origin     string              `json:"origin"`
	Name       string              `json:"name"`
	Created    time.Time           `json:"created_at"`
	Credential webauthn.Credential `json:"credential"`
}

// WithPasskeys serializes reads and updates for this store, including when
// the web handler is replaced on reload. A nil result leaves the file alone.
func (s *DbUtils) WithPasskeys(change func([]PasskeyRecord) ([]PasskeyRecord, error)) error {
	s.JsonDb.passkeyLock.Lock()
	defer s.JsonDb.passkeyLock.Unlock()

	path := filepath.Join(s.JsonDb.RunPath, "conf", "passkeys.json")
	var records []PasskeyRecord
	raw, err := os.ReadFile(path)
	switch {
	case err == nil:
		if err := json.Unmarshal(raw, &records); err != nil {
			return err
		}
	case !errors.Is(err, os.ErrNotExist):
		return err
	}

	next, err := change(records)
	if err != nil || next == nil {
		return err
	}
	data, err := json.MarshalIndent(next, "", "  ")
	if err != nil {
		return err
	}
	return cfgfile.WriteFile(path, data, 0600)
}
