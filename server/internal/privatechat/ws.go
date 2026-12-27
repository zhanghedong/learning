package privatechat

import (
	"context"
	"encoding/json"
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/coder/websocket"
)

type wsClient struct {
	conn        *websocket.Conn
	cancel      context.CancelFunc
	userID      string
	sessionHash string
	deviceID    string
	roomID      string
	grantHash   string
	expiresAt   int64
	sendCh      chan []byte
}

type wsHub struct {
	mu        sync.RWMutex
	byRoom    map[string]map[*wsClient]struct{}
	byUser    map[string]map[*wsClient]struct{}
	bySession map[string]map[*wsClient]struct{}
	byDevice  map[string]map[*wsClient]struct{}
}

func newWSHub() *wsHub {
	return &wsHub{
		byRoom:    make(map[string]map[*wsClient]struct{}),
		byUser:    make(map[string]map[*wsClient]struct{}),
		bySession: make(map[string]map[*wsClient]struct{}),
		byDevice:  make(map[string]map[*wsClient]struct{}),
	}
}

func (h *wsHub) add(c *wsClient) {
	h.mu.Lock()
	defer h.mu.Unlock()
	addToSet(h.byRoom, c.roomID, c)
	addToSet(h.byUser, c.userID, c)
	addToSet(h.bySession, c.sessionHash, c)
	addToSet(h.byDevice, c.deviceID, c)
}

func (h *wsHub) remove(c *wsClient) {
	h.mu.Lock()
	defer h.mu.Unlock()
	removeFromSet(h.byRoom, c.roomID, c)
	removeFromSet(h.byUser, c.userID, c)
	removeFromSet(h.bySession, c.sessionHash, c)
	removeFromSet(h.byDevice, c.deviceID, c)
}

func addToSet(m map[string]map[*wsClient]struct{}, key string, c *wsClient) {
	s, ok := m[key]
	if !ok {
		s = make(map[*wsClient]struct{})
		m[key] = s
	}
	s[c] = struct{}{}
}

func removeFromSet(m map[string]map[*wsClient]struct{}, key string, c *wsClient) {
	if s, ok := m[key]; ok {
		delete(s, c)
		if len(s) == 0 {
			delete(m, key)
		}
	}
}

func (h *wsHub) notifyRoomChanged(roomID string, latestSeq int64, nowUnix int64) {
	payload, _ := json.Marshal(map[string]string{
		"type":      "changed",
		"roomId":    roomID,
		"latestSeq": strconv.FormatInt(latestSeq, 10),
	})
	h.mu.RLock()
	clients := make([]*wsClient, 0, len(h.byRoom[roomID]))
	for c := range h.byRoom[roomID] {
		clients = append(clients, c)
	}
	h.mu.RUnlock()
	for _, c := range clients {
		if c.expiresAt <= nowUnix {
			c.cancel()
			continue
		}
		select {
		case c.sendCh <- payload:
		default:
			// Slow consumer: drop frame; client will catch up on heartbeat/poll.
		}
	}
}

func (h *wsHub) closeMatching(clients []*wsClient) {
	for _, c := range clients {
		c.cancel()
	}
}

func (h *wsHub) disconnectSession(sessionHash string) {
	h.mu.RLock()
	list := snapshotSet(h.bySession[sessionHash])
	h.mu.RUnlock()
	h.closeMatching(list)
}

func (h *wsHub) disconnectUser(userID string) {
	h.mu.RLock()
	list := snapshotSet(h.byUser[userID])
	h.mu.RUnlock()
	h.closeMatching(list)
}

func (h *wsHub) disconnectDevice(deviceID string) {
	h.mu.RLock()
	list := snapshotSet(h.byDevice[deviceID])
	h.mu.RUnlock()
	h.closeMatching(list)
}

func (h *wsHub) disconnectRoom(roomID string) {
	h.mu.RLock()
	list := snapshotSet(h.byRoom[roomID])
	h.mu.RUnlock()
	h.closeMatching(list)
}

func (h *wsHub) disconnectGrant(deviceID, roomID string) {
	h.mu.RLock()
	var list []*wsClient
	for c := range h.byDevice[deviceID] {
		if c.roomID == roomID {
			list = append(list, c)
		}
	}
	h.mu.RUnlock()
	h.closeMatching(list)
}

func snapshotSet(s map[*wsClient]struct{}) []*wsClient {
	if len(s) == 0 {
		return nil
	}
	out := make([]*wsClient, 0, len(s))
	for c := range s {
		out = append(out, c)
	}
	return out
}

// Public invalidation hooks for the host api package.
func (s *Service) DisconnectSession(sessionHash string) { s.hub.disconnectSession(sessionHash) }
func (s *Service) DisconnectUser(userID string)         { s.hub.disconnectUser(userID) }

func (s *Service) handleWS(w http.ResponseWriter, r *http.Request) {
	ga, err := s.authenticateGrant(r, "")
	if err != nil {
		writeErr(w, err)
		return
	}
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{
		InsecureSkipVerify: true, // Native RN clients do not send Origin.
	})
	if err != nil {
		return
	}
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()

	client := &wsClient{
		conn:        conn,
		cancel:      cancel,
		userID:      ga.principal.UserID,
		sessionHash: ga.principal.SessionHash,
		deviceID:    ga.deviceID,
		roomID:      ga.roomID,
		grantHash:   ga.grantHash,
		expiresAt:   ga.expiresAt,
		sendCh:      make(chan []byte, 32),
	}
	s.hub.add(client)
	defer func() {
		s.hub.remove(client)
		_ = conn.Close(websocket.StatusNormalClosure, "closed")
	}()

	// Writer + heartbeat + grant expiry loop
	go func() {
		defer cancel()
		ticker := time.NewTicker(wsHeartbeatPeriod)
		defer ticker.Stop()
		expiryDelay := time.Until(time.Unix(client.expiresAt, 0))
		if expiryDelay <= 0 {
			return
		}
		expiryTimer := time.NewTimer(expiryDelay)
		defer expiryTimer.Stop()

		for {
			select {
			case <-ctx.Done():
				return
			case <-expiryTimer.C:
				_ = conn.Close(websocket.StatusPolicyViolation, "grant_expired")
				return
			case msg := <-client.sendCh:
				wctx, wcancel := context.WithTimeout(ctx, 10*time.Second)
				err := conn.Write(wctx, websocket.MessageText, msg)
				wcancel()
				if err != nil {
					return
				}
			case <-ticker.C:
				if !s.isGrantStillValid(ctx, client.grantHash, client.roomID, client.deviceID) {
					_ = conn.Close(websocket.StatusPolicyViolation, "grant_revoked")
					return
				}
				pctx, pcancel := context.WithTimeout(ctx, 10*time.Second)
				err := conn.Ping(pctx)
				pcancel()
				if err != nil {
					return
				}
			}
		}
	}()

	// Reader loop (only drains pings/closes; client messages are ignored)
	for {
		_, _, err := conn.Read(ctx)
		if err != nil {
			return
		}
	}
}
