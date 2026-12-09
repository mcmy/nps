package api

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/djylb/nps/lib/file"
	"github.com/djylb/nps/lib/instancekey"
	"github.com/djylb/nps/lib/logevent"
	webservice "github.com/djylb/nps/web/service"
	"github.com/djylb/slogx"
	"github.com/go-webauthn/webauthn/protocol"
	"github.com/go-webauthn/webauthn/webauthn"
)

const (
	passkeyChallengeKey = "passkey_flow"
	passkeyAccountKey   = "passkey_account"
	passkeyCredential   = "passkey_credential"
	passkeyTimeout      = 5 * time.Minute
	maxPasskeyFlows     = 4096
	maxAccountPasskeys  = 32
)

var (
	errPasskeyVerification = errors.New("passkey verification failed")
	errPasskeyLimit        = errors.New("too many pending passkey requests")
	errPasskeyNotFound     = errors.New("passkey not found")
	errPasskeyDuplicate    = errors.New("passkey already registered")
	errPasskeyAccountLimit = errors.New("account passkey limit reached")
)

type Passkeys struct {
	store *file.DbUtils
	key   []byte

	mu    sync.Mutex
	flows map[string]passkeyFlow
}

type passkeyFlow struct {
	Session webauthn.SessionData
	Origin  string
	Login   bool
	Account []byte
	IP      string
}

func NewPasskeys(db *file.DbUtils, keyPath string) (*Passkeys, error) {
	instance, err := instancekey.LoadOrCreate(keyPath)
	if err != nil {
		return nil, err
	}
	key, err := instance.DeriveKey("nps/passkey/account/v1", 32)
	if err != nil {
		return nil, err
	}
	return &Passkeys{store: db, key: key, flows: make(map[string]passkeyFlow)}, nil
}

type passkeyUser struct {
	binding     file.PasskeyBinding
	credentials []webauthn.Credential
}

func (u passkeyUser) WebAuthnID() []byte                         { return u.binding.Fingerprint }
func (u passkeyUser) WebAuthnName() string                       { return u.binding.Username }
func (u passkeyUser) WebAuthnDisplayName() string                { return u.binding.Username }
func (u passkeyUser) WebAuthnCredentials() []webauthn.Credential { return u.credentials }

type passkeyInput struct {
	Name       string          `json:"name"`
	ID         string          `json:"id"`
	Credential json.RawMessage `json:"credential"`
}

type passkeySummary struct {
	ID      string    `json:"id"`
	Name    string    `json:"name"`
	Created time.Time `json:"created_at"`
}

func (a *App) HandlePasskey(c Context, r *http.Request, action string) {
	c.SetResponseHeader("Cache-Control", "no-store")
	cfg := a.currentConfig()
	origin, rpID, ok := resolvePasskeyOrigin(r, cfg.Web.PasskeyOrigin)
	if !ok {
		passkeyError(c, http.StatusForbidden, "passkeys require the configured HTTPS origin or HTTP localhost")
		return
	}
	media, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || media != "application/json" {
		passkeyError(c, http.StatusUnsupportedMediaType, "application/json required")
		return
	}

	p := a.Passkeys
	login := strings.HasPrefix(action, "login/")
	var flow passkeyFlow
	if strings.HasSuffix(action, "/finish") {
		flow = p.takeChallenge(c)
	}
	ip := VisitorIP(c, cfg)
	policy := a.loginPolicy()
	if login && policy.IsIPBanned(ip) {
		passkeyError(c, http.StatusForbidden, "login temporarily restricted")
		return
	}
	var binding file.PasskeyBinding
	if !login {
		identity := currentSessionIdentityWithResolverAndFallback(c, a.Services.Permissions, cfg.Web.Username)
		binding, err = webservice.PasskeyBinding(cfg, a.Services.Repository, p.key, identity)
		if err != nil || sessionString(c, passkeyAccountKey) != encodePasskeyID(binding.Fingerprint) {
			passkeyError(c, http.StatusUnauthorized, "sign in again with your account credentials")
			return
		}
	}

	var input passkeyInput
	dec := json.NewDecoder(r.Body)
	if err := dec.Decode(&input); err != nil || dec.Decode(new(any)) != io.EOF {
		passkeyError(c, http.StatusBadRequest, "invalid passkey request")
		return
	}
	if action == "list" || action == "delete" {
		a.managePasskeys(c, action, origin, binding, input.ID)
		return
	}

	timeout := webauthn.TimeoutConfig{Enforce: true, Timeout: passkeyTimeout, TimeoutUVD: passkeyTimeout}
	web, err := webauthn.New(&webauthn.Config{
		RPDisplayName: cfg.App.Name,
		RPID:          rpID, RPOrigins: []string{origin},
		AuthenticatorSelection: protocol.AuthenticatorSelection{UserVerification: protocol.VerificationRequired},
		Timeouts:               webauthn.TimeoutsConfig{Login: timeout, Registration: timeout},
	})
	if err != nil {
		log.Error("passkey configuration", "err", err)
		passkeyError(c, http.StatusInternalServerError, "passkeys unavailable")
		return
	}
	if strings.HasSuffix(action, "/begin") {
		a.startPasskey(c, web, origin, ip, login, binding)
		return
	}
	if flow.Origin != origin || flow.Login != login || !bytes.Equal(binding.Fingerprint, flow.Account) || !time.Now().Before(flow.Session.Expires) {
		passkeyError(c, http.StatusBadRequest, "passkey challenge expired")
		return
	}
	if !login {
		a.registerPasskey(c, web, flow, binding, input)
		return
	}
	a.loginPasskey(c, web, flow, input, ip)
}

func resolvePasskeyOrigin(r *http.Request, configured string) (origin, rpID string, ok bool) {
	origin = r.Header.Get("Origin")
	u, err := url.Parse(origin)
	if err != nil || u.Hostname() == "" || u.User != nil || origin != u.Scheme+"://"+u.Host {
		return "", "", false
	}
	rpID = strings.ToLower(u.Hostname())
	if u.Scheme != "https" && !(u.Scheme == "http" && rpID == "localhost") {
		return "", "", false
	}
	if configured != "" {
		return origin, rpID, origin == configured
	}
	return origin, rpID, strings.EqualFold(u.Host, r.Host) && (u.Scheme == "http" || r.TLS != nil)
}

func encodePasskeyID(id []byte) string { return base64.RawURLEncoding.EncodeToString(id) }

func passkeyCredentialToken(origin string, id []byte) string {
	hash := sha256.New()
	hash.Write([]byte(origin))
	hash.Write([]byte{0})
	hash.Write(id)
	return encodePasskeyID(hash.Sum(nil))
}

// RevokeStalePasskeySession checks the credential and its current account before
// the router derives an actor. Password and automatic sessions use their
// existing lifecycle. A revoked session is anonymous for the current request.
func (a *App) RevokeStalePasskeySession(c Context) bool {
	if c.SessionValue("auth") != true {
		return false
	}
	cfg := a.currentConfig()
	identity := currentSessionIdentityWithResolverAndFallback(c, a.Services.Permissions, cfg.Web.Username)
	if identity == nil || !identity.IsPasskeyLogin() {
		return false
	}
	p := a.Passkeys
	token := identity.Attributes[passkeyCredential]
	if p != nil && token != "" {
		binding, err := webservice.PasskeyBinding(cfg, a.Services.Repository, p.key, identity)
		if err == nil && sessionString(c, passkeyAccountKey) == encodePasskeyID(binding.Fingerprint) {
			err = p.store.WithPasskeys(func(records []file.PasskeyRecord) ([]file.PasskeyRecord, error) {
				for _, record := range records {
					if (cfg.Web.PasskeyOrigin == "" || record.Origin == cfg.Web.PasskeyOrigin) &&
						bytes.Equal(record.Binding.Fingerprint, binding.Fingerprint) &&
						passkeyCredentialToken(record.Origin, record.Credential.ID) == token {
						return nil, nil
					}
				}
				return nil, errPasskeyNotFound
			})
			if err == nil {
				return false
			}
		}
	}
	a.clearLoginSession(c)
	return true
}

func passkeyError(c Context, code int, msg string) {
	c.RespondJSON(code, StatusMessageResponse{Msg: msg})
}

func passkeyStoreError(c Context, err error) {
	switch {
	case errors.Is(err, errPasskeyVerification):
		passkeyError(c, http.StatusUnauthorized, err.Error())
	case errors.Is(err, errPasskeyLimit):
		passkeyError(c, http.StatusTooManyRequests, err.Error())
	case errors.Is(err, errPasskeyNotFound):
		passkeyError(c, http.StatusNotFound, err.Error())
	case errors.Is(err, errPasskeyDuplicate), errors.Is(err, errPasskeyAccountLimit):
		passkeyError(c, http.StatusConflict, err.Error())
	default:
		log.Error("passkey operation", "err", err)
		passkeyError(c, http.StatusInternalServerError, "passkey operation unavailable")
	}
}

func (a *App) startPasskey(c Context, web *webauthn.WebAuthn, origin, ip string, login bool, binding file.PasskeyBinding) {
	p := a.Passkeys
	var options any
	var session *webauthn.SessionData
	var err error
	if login {
		options, session, err = web.BeginDiscoverableLogin(webauthn.WithUserVerification(protocol.VerificationRequired))
	} else {
		user := passkeyUser{binding: binding}
		err = p.store.WithPasskeys(func(records []file.PasskeyRecord) ([]file.PasskeyRecord, error) {
			for _, record := range records {
				if record.Origin == origin && bytes.Equal(record.Binding.Fingerprint, binding.Fingerprint) {
					user.credentials = append(user.credentials, record.Credential)
				}
			}
			return nil, nil
		})
		if err == nil {
			if len(user.credentials) >= maxAccountPasskeys {
				passkeyStoreError(c, errPasskeyAccountLimit)
				return
			}
			options, session, err = web.BeginRegistration(user,
				webauthn.WithResidentKeyRequirement(protocol.ResidentKeyRequirementRequired),
				webauthn.WithExclusions(webauthn.Credentials(user.credentials).CredentialDescriptors()))
		}
	}
	if err == nil {
		err = p.saveChallenge(c, passkeyFlow{Session: *session, Origin: origin, Login: login, Account: binding.Fingerprint, IP: ip})
	}
	if err != nil {
		passkeyStoreError(c, err)
		return
	}
	c.RespondJSON(http.StatusOK, map[string]any{"status": 1, "options": options})
}

func (p *Passkeys) saveChallenge(c Context, flow passkeyFlow) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	delete(p.flows, sessionString(c, passkeyChallengeKey))
	now := time.Now()
	pending := 0
	for token, existing := range p.flows {
		if !now.Before(existing.Session.Expires) {
			delete(p.flows, token)
		} else if existing.IP == flow.IP {
			pending++
		}
	}
	if len(p.flows) >= maxPasskeyFlows || pending >= 32 {
		return errPasskeyLimit
	}

	token := rand.Text()
	if err := c.SetSessionValue(passkeyChallengeKey, token); err != nil {
		return err
	}
	p.flows[token] = flow
	return nil
}

func (p *Passkeys) takeChallenge(c Context) passkeyFlow {
	token := sessionString(c, passkeyChallengeKey)
	if token == "" {
		return passkeyFlow{}
	}
	p.mu.Lock()
	flow := p.flows[token]
	delete(p.flows, token)
	p.mu.Unlock()
	deleteSession(c, passkeyChallengeKey)
	return flow
}

func (a *App) registerPasskey(c Context, web *webauthn.WebAuthn, flow passkeyFlow, binding file.PasskeyBinding, input passkeyInput) {
	name := strings.TrimSpace(input.Name)
	if name == "" {
		name = "Passkey"
	}
	if len(name) > 128 {
		passkeyError(c, http.StatusBadRequest, "passkey name is too long")
		return
	}

	user := passkeyUser{binding: binding}
	parsed, err := protocol.ParseCredentialCreationResponseBody(bytes.NewReader(input.Credential))
	if err != nil {
		passkeyError(c, http.StatusBadRequest, errPasskeyVerification.Error())
		return
	}
	credential, err := web.CreateCredential(user, flow.Session, parsed)
	if err != nil {
		passkeyError(c, http.StatusBadRequest, errPasskeyVerification.Error())
		return
	}
	err = a.Passkeys.store.WithPasskeys(func(records []file.PasskeyRecord) ([]file.PasskeyRecord, error) {
		count := 0
		for _, record := range records {
			if record.Origin != flow.Origin {
				continue
			}
			if bytes.Equal(record.Credential.ID, credential.ID) {
				return nil, errPasskeyDuplicate
			}
			if bytes.Equal(record.Binding.Fingerprint, binding.Fingerprint) {
				count++
			}
		}
		if count >= maxAccountPasskeys {
			return nil, errPasskeyAccountLimit
		}
		return append(records, file.PasskeyRecord{
			Binding: binding, Origin: flow.Origin, Name: name, Created: time.Now().UTC(), Credential: *credential,
		}), nil
	})
	if err != nil {
		passkeyStoreError(c, err)
		return
	}
	ajax(c, "passkey registered", 1)
}

func (a *App) loginPasskey(c Context, web *webauthn.WebAuthn, flow passkeyFlow, input passkeyInput, ip string) {
	p := a.Passkeys
	policy := a.loginPolicy()
	cfg := a.currentConfig()
	var identity *webservice.SessionIdentity
	var fingerprint []byte
	parsed, err := protocol.ParseCredentialRequestResponseBody(bytes.NewReader(input.Credential))
	if err != nil {
		policy.RecordIPFailure(ip)
		passkeyStoreError(c, errPasskeyVerification)
		return
	}

	err = p.store.WithPasskeys(func(records []file.PasskeyRecord) ([]file.PasskeyRecord, error) {
		index := slices.IndexFunc(records, func(record file.PasskeyRecord) bool {
			return record.Origin == flow.Origin && bytes.Equal(record.Credential.ID, parsed.RawID)
		})
		if index < 0 {
			return nil, errPasskeyVerification
		}
		record := records[index]
		_, credential, err := web.ValidatePasskeyLogin(func(id, handle []byte) (webauthn.User, error) {
			if !bytes.Equal(id, record.Credential.ID) || !bytes.Equal(handle, record.Binding.Fingerprint) {
				return nil, errPasskeyVerification
			}
			return passkeyUser{binding: record.Binding, credentials: []webauthn.Credential{record.Credential}}, nil
		}, flow.Session, parsed)
		if err != nil || credential.Authenticator.CloneWarning {
			return nil, errPasskeyVerification
		}
		identity, err = webservice.PasskeyIdentity(cfg, a.Services.Repository, p.key, record.Binding)
		if err != nil || policy.IsUserBanned(identity.Username) {
			return nil, errPasskeyVerification
		}
		fingerprint = record.Binding.Fingerprint
		identity.Attributes[passkeyCredential] = passkeyCredentialToken(record.Origin, record.Credential.ID)
		records[index].Credential = *credential
		return records, nil
	})
	if err != nil {
		if errors.Is(err, errPasskeyVerification) {
			policy.RecordIPFailure(ip)
			loginFailed(ip, "", "passkey")
		}
		passkeyStoreError(c, err)
		return
	}
	if err = c.SetSessionValue(passkeyAccountKey, encodePasskeyID(fingerprint)); err == nil {
		err = applySessionIdentity(c, identity)
	}
	if err != nil {
		_ = clearSessionIdentity(c)
		passkeyStoreError(c, err)
		return
	}
	deleteSession(c, "login_nonce")
	a.system().RegisterManagementAccess(ip, identity.ClientIDs, identity.IsAdmin)
	policy.ClearUserFailures(identity.Username)
	slogx.Emit(c.BaseContext(), log, &logevent.LoginOK, "src_ip", ip, "user", identity.Username)
	ajax(c, "login success", 1)
}

func (a *App) managePasskeys(c Context, action, origin string, binding file.PasskeyBinding, id string) {
	items := make([]passkeySummary, 0)
	err := a.Passkeys.store.WithPasskeys(func(records []file.PasskeyRecord) ([]file.PasskeyRecord, error) {
		for index, record := range records {
			if record.Origin != origin || !bytes.Equal(record.Binding.Fingerprint, binding.Fingerprint) {
				continue
			}
			identifier := encodePasskeyID(record.Credential.ID)
			if action == "delete" && id == identifier {
				return slices.Delete(records, index, index+1), nil
			}
			items = append(items, passkeySummary{ID: identifier, Name: record.Name, Created: record.Created})
		}
		if action == "delete" {
			return nil, errPasskeyNotFound
		}
		return nil, nil
	})
	if err != nil {
		passkeyStoreError(c, err)
		return
	}
	relogin := action == "delete" && a.RevokeStalePasskeySession(c)
	c.RespondJSON(http.StatusOK, map[string]any{"status": 1, "items": items, "relogin": relogin})
}

func (a *App) pinPasskeyAccount(c Context, identity *webservice.SessionIdentity) {
	if a.Passkeys == nil {
		return
	}
	a.Passkeys.takeChallenge(c)
	binding, err := webservice.PasskeyBinding(a.currentConfig(), a.Services.Repository, a.Passkeys.key, identity)
	if err != nil {
		deleteSession(c, passkeyAccountKey)
		return
	}
	setSession(c, passkeyAccountKey, encodePasskeyID(binding.Fingerprint))
}

func (a *App) PasskeyPage(c Context) {
	if sessionString(c, passkeyAccountKey) == "" {
		c.Redirect(http.StatusFound, joinBase(a.currentConfig().Web.BaseURL, "/login/index"))
		return
	}
	_, page, err := a.buildPage(c, "index", "index")
	if err != nil || page == nil {
		respondEmpty(c, http.StatusNotFound)
		return
	}
	c.SetResponseHeader("Cache-Control", "no-store")
	page.Template = "public/passkeys.html"
	renderPage(c, page)
}
