package session

import (
	"context"
	"crypto/hmac"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"time"

	"github.com/djylb/nps/internal/coreproto/coreapi"
	"github.com/djylb/nps/internal/coreproto/wire"
	"github.com/zmuxio/zmux-go"
)

const managedActivate = 1

func (s *serverSession) ManagedNetwork() (string, bool) {
	return hex.EncodeToString(s.t.hello.ManagedNetwork), !s.visitorOnly && !s.configOnly &&
		managedEncrypted(s.zc) && s.t.hello.HasCap(wire.CapManagedListen) && s.t.hello.HasCap(wire.CapLink)
}

func managedEncrypted(zc *zmux.Conn) bool {
	switch zc.ConnectionState().WeakestRecordMode {
	case zmux.RecordSealed, zmux.RecordBound:
		return true
	default:
		return false
	}
}

func (s *serverSession) MatchesClientKey(key string) bool {
	handle, _, err := wire.Derive(key)
	return err == nil && hmac.Equal(handle, s.t.handle[:])
}

func (s *serverSession) PrepareManagedListen(ctx context.Context, cfg coreapi.ManagedListen) (net.Conn, error) {
	if _, ok := s.ManagedNetwork(); !ok {
		return nil, errors.New("NPC does not support managed client links on this session")
	}
	body, err := json.Marshal(cfg)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, linkOpenTimeout)
	defer cancel()
	st, err := s.zc.OpenStreamSync(ctx)
	if err != nil {
		return nil, err
	}
	lc := s.conn(st)
	stop := context.AfterFunc(ctx, func() { _ = lc.Close() })
	deadline, _ := ctx.Deadline()
	_ = lc.SetDeadline(deadline)
	if err = st.SetPreamble(wire.AppendOpenInfo(nil, wire.OpManagedListen)); err == nil {
		_, err = lc.Write(append(wire.AppendVarint(nil, uint64(len(body))), body...))
	}
	if err == nil {
		var rep wire.Reply
		rep, err = wire.ReadReply(lc, replyLimit)
		if err == nil && rep.Code != wire.CodeOK {
			err = fmt.Errorf("NPC listener: %s", rep.Reason)
		}
	}
	if !stop() || ctx.Err() != nil {
		err = ctx.Err()
	}
	if err != nil {
		_ = lc.Close()
		return nil, err
	}
	_ = lc.SetDeadline(time.Time{})
	return lc, nil
}

func (s *clientSession) serveManagedListen(ctx context.Context, lc *linkConn, fields []byte) {
	defer lc.Close()
	if s.d.cfg.ManagedListen == nil || s.visitorOnly || !managedEncrypted(s.zc) || len(fields) != 0 {
		failLink(lc, true, wire.CodeUnsupported)
		return
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	stop := context.AfterFunc(ctx, func() { _ = lc.Close() })
	defer stop()
	_ = lc.SetReadDeadline(time.Now().Add(linkOpenTimeoutProvider))
	n, err := wire.ReadVarintFrom(lc)
	if err != nil || n > 1024 {
		failLink(lc, true, wire.CodeMalformed)
		return
	}
	body := make([]byte, n)
	var cfg coreapi.ManagedListen
	if _, err := io.ReadFull(lc, body); err != nil || json.Unmarshal(body, &cfg) != nil || len(cfg.Access) != 32 {
		failLink(lc, true, wire.CodeMalformed)
		return
	}
	outer := NewOuterSessions(s.d)
	outer.Keep = true
	v := NewVisitor(VisitorConfig{Outer: outer, Session: s, Access: cfg.Access, Mode: ConnModeOf(cfg.Mode)})
	defer v.Close()
	binding, err := s.d.cfg.ManagedListen(ctx, cfg, v)
	code, reason := wire.CodeOK, ""
	if err != nil {
		code, reason = wire.CodeGeneralFailure, err.Error()
	} else {
		defer binding.Close()
	}
	_ = lc.SetWriteDeadline(time.Now().Add(linkOpenTimeoutProvider))
	if _, err := lc.Write(wire.AppendReply(nil, code, reason, nil)); err != nil {
		return
	}
	if code != wire.CodeOK {
		lc.SetReliableBoundary()
		return
	}
	var activate [1]byte
	_ = lc.SetReadDeadline(time.Time{})
	if _, err := io.ReadFull(lc, activate[:]); err != nil || activate[0] != managedActivate {
		return
	}
	binding.Start()
	_, _ = lc.Read(activate[:]) // the coordinator closes its write side to revoke
	cancel()
}

func (v *Visitor) session(ctx context.Context) (*clientSession, error) {
	if s := v.cfg.Session; s != nil {
		if err := s.zc.Context().Err(); err != nil {
			return nil, err
		}
		return s, nil
	}
	return v.cfg.Outer.get(ctx)
}
