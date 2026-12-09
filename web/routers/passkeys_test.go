package routers

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"encoding/pem"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/djylb/nps/lib/crypt"
	"github.com/djylb/nps/lib/file"
	"github.com/djylb/nps/lib/model"
	"github.com/djylb/nps/lib/runenv"
	"github.com/djylb/nps/lib/servercfg"
	"github.com/fxamacker/cbor/v2"
)

func TestPasskeyHTTP(t *testing.T) {
	// Use a proxy-facing origin different from the backend host and a web prefix.
	const origin = "https://nps.example:8443"
	const prefix = "/manage"
	const passkeyURL = prefix + "/api/v1/auth/passkeys/"
	configPath := writeTestConfig(t, "nps.conf", "web_username=admin\nweb_password=secret\n"+
		"web_base_url="+prefix+"\npasskey_origin="+origin+"\nallow_user_login=true\n"+
		"login_ban_time=0\nlogin_max_fail_times=100\nopen_captcha=false\n")

	if err := servercfg.Load(configPath); err != nil {
		t.Fatal(err)
	}
	oldPath := runenv.ConfPath
	runenv.ConfPath = testRepoRoot(t)
	t.Cleanup(func() { runenv.ConfPath = oldPath })

	db := resetTestDB(t)
	run := db.JsonDb.RunPath
	createTestClient(t, db, 7, "alice", "fixture")
	// Older stores can contain several accounts sharing web credentials.
	db.JsonDb.Clients.Store(8, &model.Client{Id: 8, Status: true, VerifyKey: "legacy-key", WebUserName: "alice", WebPassword: "fixture"})
	createTestClient(t, db, 9, "bob", "fixture")
	handler := mustInit(t, db)
	call := func(method, path, requestOrigin string, cookies []*http.Cookie, data any, want int) *httptest.ResponseRecorder {
		t.Helper()
		body, err := json.Marshal(data)
		if err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest(method, "http://backend.internal"+path, bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", requestOrigin)
		for _, cookie := range cookies {
			req.AddCookie(cookie)
		}
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, req)
		if res.Code != want {
			t.Fatalf("%s %s got %d, want %d: %s", method, path, res.Code, want, res.Body)
		}
		return res
	}
	post := func(action string, cookies []*http.Cookie, data any, want int) *httptest.ResponseRecorder {
		t.Helper()
		return call(http.MethodPost, passkeyURL+action, origin, cookies, data, want)
	}
	passwordLogin := func(username, password string) []*http.Cookie {
		t.Helper()
		page := call(http.MethodGet, prefix+"/auth/page/login/index", origin, nil, nil, http.StatusOK)
		data := passkeyJSON(t, page)["data"].(map[string]any)
		nonce := data["login_nonce"].(string)
		publicKey := data["public_key"].(string)
		block, _ := pem.Decode([]byte(publicKey))
		if block == nil {
			t.Fatal("invalid public key")
		}
		pub, err := x509.ParsePKIXPublicKey(block.Bytes)
		if err != nil {
			t.Fatal(err)
		}
		payload, err := json.Marshal(crypt.LoginPayload{Nonce: nonce, Timestamp: time.Now().UnixMilli(), Password: password})
		if err != nil {
			t.Fatal(err)
		}
		cipher, err := rsa.EncryptOAEP(sha256.New(), rand.Reader, pub.(*rsa.PublicKey), payload, nil)
		if err != nil {
			t.Fatal(err)
		}
		encrypted := base64.StdEncoding.EncodeToString(cipher)
		result := performFormRequest(handler, http.MethodPost, prefix+"/api/v1/login/verify", page.Result().Cookies(),
			map[string]string{"username": username, "password": encrypted})
		if !strings.Contains(result.Body.String(), `"status":1`) {
			t.Fatal(result.Body.String())
		}
		return result.Result().Cookies()
	}

	post("list", nil, struct{}{}, http.StatusUnauthorized)
	post("register/begin", nil, struct{}{}, http.StatusUnauthorized)
	call(http.MethodPost, passkeyURL+"login/begin", "https://elsewhere.example", nil, struct{}{}, http.StatusForbidden)
	current := passwordLogin("alice", "fixture")
	reg := post("register/begin", current, struct{}{}, http.StatusOK)
	regSession := reg.Result().Cookies()
	options := passkeyJSON(t, reg)["options"].(map[string]any)["publicKey"].(map[string]any)
	selection := options["authenticatorSelection"].(map[string]any)
	if selection["residentKey"] != "required" || selection["userVerification"] != "required" {
		t.Fatal(selection)
	}
	clientHandle := options["user"].(map[string]any)["id"].(string)
	credentialID := []byte("authenticator-credential")
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	rp := sha256.Sum256([]byte("nps.example"))
	cose, err := cbor.Marshal(map[int]any{1: 2, 3: -7, -1: 1, -2: key.X.FillBytes(make([]byte, 32)), -3: key.Y.FillBytes(make([]byte, 32))})
	if err != nil {
		t.Fatal(err)
	}
	enc := base64.RawURLEncoding.EncodeToString
	credential := func(response map[string]any) map[string]any {
		return map[string]any{"credential": map[string]any{"id": enc(credentialID), "rawId": enc(credentialID), "type": "public-key", "response": response}, "name": "Laptop"}
	}
	clientData := func(kind string, challenge any, assertionOrigin string) []byte {
		t.Helper()
		data, err := json.Marshal(map[string]any{"type": "webauthn." + kind, "challenge": challenge, "origin": assertionOrigin})
		if err != nil {
			t.Fatal(err)
		}
		return data
	}
	authData := append(bytes.Clone(rp[:]), 0x45, 0, 0, 0, 0)
	authData = append(authData, make([]byte, 16)...)
	authData = binary.BigEndian.AppendUint16(authData, uint16(len(credentialID)))
	authData = append(append(authData, credentialID...), cose...)
	attestation, err := cbor.Marshal(map[string]any{"fmt": "none", "authData": authData, "attStmt": map[string]any{}})
	if err != nil {
		t.Fatal(err)
	}
	creation := credential(map[string]any{
		"attestationObject": enc(attestation), "clientDataJSON": enc(clientData("create", options["challenge"], origin)),
	})
	post("register/finish", regSession, creation, http.StatusOK)
	post("register/finish", regSession, creation, http.StatusBadRequest)
	if info, err := os.Stat(filepath.Join(run, "conf", "passkeys.json")); err != nil || (runtime.GOOS != "windows" && info.Mode().Perm() != 0600) {
		t.Fatalf("stored credentials permissions: %v, %v", info, err)
	}
	another := passwordLogin("bob", "fixture")
	if items := passkeyJSON(t, post("list", another, struct{}{}, http.StatusOK))["items"].([]any); len(items) != 0 {
		t.Fatal(items)
	}
	post("delete", another, map[string]any{"id": enc(credentialID)}, http.StatusNotFound)

	assertion := func(begin *httptest.ResponseRecorder, claimOrigin string, rpHash []byte, flags byte, count uint32) map[string]any {
		t.Helper()
		options := passkeyJSON(t, begin)["options"].(map[string]any)["publicKey"].(map[string]any)
		cd := clientData("get", options["challenge"], claimOrigin)
		ad := binary.BigEndian.AppendUint32(append(bytes.Clone(rpHash), flags), count)
		cdHash := sha256.Sum256(cd)
		digest := sha256.Sum256(append(bytes.Clone(ad), cdHash[:]...))
		sig, err := ecdsa.SignASN1(rand.Reader, key, digest[:])
		if err != nil {
			t.Fatal(err)
		}
		return credential(map[string]any{
			"authenticatorData": enc(ad), "clientDataJSON": enc(cd), "signature": enc(sig), "userHandle": clientHandle,
		})
	}
	pending := post("login/begin", nil, struct{}{}, http.StatusOK)
	handler = mustInit(t, db)
	post("login/finish", pending.Result().Cookies(), assertion(pending, origin, rp[:], 5, 1), http.StatusBadRequest)
	// Exercise the persisted accounts and credential after reopening the store.
	db, err = file.Open(run)
	if err != nil {
		t.Fatal(err)
	}
	handler = mustInit(t, db)
	for _, invalid := range []struct {
		origin string
		rp     []byte
		flags  byte
	}{
		{"https://other.example", rp[:], 5}, {origin, make([]byte, 32), 5}, {origin, rp[:], 1},
	} {
		pending = post("login/begin", nil, struct{}{}, http.StatusOK)
		post("login/finish", pending.Result().Cookies(), assertion(pending, invalid.origin, invalid.rp, invalid.flags, 1), http.StatusUnauthorized)
	}
	pending = post("login/begin", nil, struct{}{}, http.StatusOK)
	signed := assertion(pending, origin, rp[:], 5, 1)
	post("login/finish", nil, signed, http.StatusBadRequest)
	login := post("login/finish", pending.Result().Cookies(), signed, http.StatusOK)
	post("login/finish", pending.Result().Cookies(), signed, http.StatusBadRequest)

	cookies := login.Result().Cookies()
	bootstrap := call(http.MethodGet, prefix+"/api/v1/auth/bootstrap", origin, cookies, nil, http.StatusOK)
	session := passkeyJSON(t, bootstrap)["session"].(map[string]any)
	ids, _ := json.Marshal(session["client_ids"])
	if session["authenticated"] != true || session["is_admin"] != false || session["username"] != "alice" || string(ids) != "[7,8]" {
		t.Fatal(session)
	}
	call(http.MethodGet, prefix+"/api/v1/global/export", origin, cookies, nil, http.StatusForbidden)
	// A client can retain a normal password session even as a passkey session
	// loses its binding after one of the clients in the enrolled scope changes.
	admin := passwordLogin("admin", "secret")
	changeStatus := func(status bool) {
		t.Helper()
		response := call(http.MethodPost, prefix+"/api/v1/client/changestatus", origin, admin, map[string]any{"id": 7, "status": status}, http.StatusOK)
		if passkeyJSON(t, response)["status"] != float64(1) {
			t.Fatal(response.Body)
		}
	}
	clientSession := func(cookies []*http.Cookie) map[string]any {
		t.Helper()
		return passkeyJSON(t, call(http.MethodGet, prefix+"/api/v1/auth/bootstrap", origin, cookies, nil, http.StatusOK))["session"].(map[string]any)
	}
	changeStatus(false)
	call(http.MethodPost, prefix+"/api/v1/client/getclient", origin, cookies, map[string]any{"id": 7}, http.StatusUnauthorized)
	if clientSession(cookies)["authenticated"] != false || clientSession(current)["authenticated"] != true {
		t.Fatal("a disabled client must revoke the passkey session and preserve password session behavior")
	}
	changeStatus(true)
	pending = post("login/begin", nil, struct{}{}, http.StatusOK)
	login = post("login/finish", pending.Result().Cookies(), assertion(pending, origin, rp[:], 5, 2), http.StatusOK)
	removed := post("delete", login.Result().Cookies(), map[string]any{"id": enc(credentialID)}, http.StatusOK)
	if passkeyJSON(t, removed)["relogin"] != true || clientSession(removed.Result().Cookies())["authenticated"] != false {
		t.Fatal("removing the active credential did not end the session")
	}
	if clientSession(current)["authenticated"] != true {
		t.Fatal("removing a passkey revoked the password session")
	}
	pending = post("login/begin", nil, struct{}{}, http.StatusOK)
	post("login/finish", pending.Result().Cookies(), assertion(pending, origin, rp[:], 5, 3), http.StatusUnauthorized)

	// The administrator uses the same lifecycle. A configuration reload
	// changes the account fingerprint while the instance key and cookie remain.
	reg = post("register/begin", admin, struct{}{}, http.StatusOK)
	options = passkeyJSON(t, reg)["options"].(map[string]any)["publicKey"].(map[string]any)
	clientHandle = options["user"].(map[string]any)["id"].(string)
	creation = credential(map[string]any{
		"attestationObject": enc(attestation), "clientDataJSON": enc(clientData("create", options["challenge"], origin)),
	})
	post("register/finish", reg.Result().Cookies(), creation, http.StatusOK)
	pending = post("login/begin", nil, struct{}{}, http.StatusOK)
	login = post("login/finish", pending.Result().Cookies(), assertion(pending, origin, rp[:], 5, 1), http.StatusOK)
	adminKey := login.Result().Cookies()
	call(http.MethodGet, prefix+"/api/v1/global/export", origin, adminKey, nil, http.StatusOK)
	config, err := os.ReadFile(configPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(configPath, bytes.Replace(config, []byte("web_password=secret"), []byte("web_password=rotated"), 1), 0600); err != nil {
		t.Fatal(err)
	}
	if err := servercfg.Load(configPath); err != nil {
		t.Fatal(err)
	}
	handler = mustInit(t, db)
	call(http.MethodGet, prefix+"/api/v1/global/export", origin, adminKey, nil, http.StatusUnauthorized)
	call(http.MethodGet, prefix+"/api/v1/global/export", origin, admin, nil, http.StatusOK)
	pending = post("login/begin", nil, struct{}{}, http.StatusOK)
	post("login/finish", pending.Result().Cookies(), assertion(pending, origin, rp[:], 5, 2), http.StatusUnauthorized)
	call(http.MethodGet, prefix+"/api/v1/global/export", origin, passwordLogin("admin", "rotated"), nil, http.StatusOK)
}

func passkeyJSON(t *testing.T, w *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	var result map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
		t.Fatalf("decode %s: %v", w.Body, err)
	}
	return result
}
