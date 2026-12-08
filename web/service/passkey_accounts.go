package service

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/json"
	"slices"
	"strings"

	"github.com/djylb/nps/lib/file"
	"github.com/djylb/nps/lib/servercfg"
)

const passkeySessionMode = "passkey"

func (identity *SessionIdentity) IsPasskeyLogin() bool {
	return identity.Attributes["login_mode"] == passkeySessionMode
}

// PasskeyBinding reads the current credentials for an authenticated scope.
// An API principal or an automatic administrator has no enrollment account.
func PasskeyBinding(cfg *servercfg.Snapshot, repo Repository, key []byte, identity *SessionIdentity) (file.PasskeyBinding, error) {
	if identity == nil || !identity.Authenticated || identity.Provider != "local" {
		return file.PasskeyBinding{}, ErrInvalidCredentials
	}
	binding := file.PasskeyBinding{
		Username:  identity.Username,
		Admin:     identity.IsAdmin,
		ClientIDs: slices.Clone(identity.ClientIDs),
		LoginMode: identity.Attributes["login_mode"],
	}
	if identity.IsPasskeyLogin() {
		binding.LoginMode = identity.Attributes["passkey_account_mode"]
	}
	slices.Sort(binding.ClientIDs)
	var err error
	binding.Fingerprint, err = passkeyFingerprint(cfg, repo, key, binding)
	return binding, err
}

// PasskeyIdentity reconstructs the original scope only while every account
// credential represented by the binding is still current.
func PasskeyIdentity(cfg *servercfg.Snapshot, repo Repository, key []byte, binding file.PasskeyBinding) (*SessionIdentity, error) {
	current, err := passkeyFingerprint(cfg, repo, key, binding)
	if err != nil || !hmac.Equal(binding.Fingerprint, current) {
		return nil, ErrInvalidCredentials
	}
	if binding.Admin {
		identity := newAdminIdentity(cfg, passkeySessionMode)
		identity.Attributes["passkey_account_mode"] = binding.LoginMode
		return identity.Normalize(), nil
	}
	return (&SessionIdentity{
		Version: SessionIdentityVersion, Authenticated: true, Kind: "user", Provider: "local",
		SubjectID: buildUserSubjectID(binding.Username, binding.ClientIDs, binding.LoginMode),
		Username:  binding.Username, ClientIDs: slices.Clone(binding.ClientIDs), Roles: []string{RoleUser},
		Attributes: map[string]string{"login_mode": passkeySessionMode, "passkey_account_mode": binding.LoginMode},
	}).Normalize(), nil
}

func passkeyFingerprint(cfg *servercfg.Snapshot, repo Repository, key []byte, binding file.PasskeyBinding) ([]byte, error) {
	if len(key) == 0 {
		return nil, ErrInvalidCredentials
	}
	mac := hmac.New(sha256.New, key)
	encode := json.NewEncoder(mac)
	if binding.Admin {
		username := strings.TrimSpace(cfg.Web.Username)
		if username == "" || username != binding.Username || (cfg.Web.Password == "" && strings.TrimSpace(cfg.Web.TOTPSecret) == "") {
			return nil, ErrInvalidCredentials
		}
		if binding.LoginMode != "password" {
			return nil, ErrInvalidCredentials
		}
		_ = encode.Encode([]string{"admin", username, cfg.Web.Password, strings.TrimSpace(cfg.Web.TOTPSecret)})
		return mac.Sum(nil), nil
	}
	if !cfg.Feature.AllowUserLogin || repo == nil || binding.Username == "" || len(binding.ClientIDs) == 0 {
		return nil, ErrInvalidCredentials
	}
	if binding.LoginMode != "password" && (binding.LoginMode != "verify_key" || !cfg.Feature.AllowUserVkeyLogin || binding.Username != "user") {
		return nil, ErrInvalidCredentials
	}

	_ = encode.Encode([]string{"client", binding.Username, binding.LoginMode})
	for _, id := range binding.ClientIDs {
		client, err := repo.GetClient(id)
		if err != nil || id <= 0 {
			return nil, ErrInvalidCredentials
		}
		client.RLock()
		valid := client.Status && !client.NoDisplay && !client.NoStore && client.VerifyKey != ""
		account := []string{client.VerifyKey, client.WebUserName, client.WebPassword, client.WebTotpSecret, client.CreateTime}
		client.RUnlock()
		if !valid || account[1] != binding.Username && !(binding.LoginMode == "verify_key" && account[1] == "" && account[2] == "") {
			return nil, ErrInvalidCredentials
		}
		_ = encode.Encode(id)
		_ = encode.Encode(account)
	}
	return mac.Sum(nil), nil
}
