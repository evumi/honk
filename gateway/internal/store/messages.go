package store

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

// Message kinds.
const (
	KindMessage = "message"
	KindEdit    = "edit"
	KindDelete  = "delete"
)

// Message is one queued item. For an edit or delete, TargetID and/or
// CollapseID say which message it applies to, and Data is the new state.
type Message struct {
	ID       int64  `json:"message_id"`
	BotID    string `json:"bot_id"` // the bot's public id
	BotKey   int64  `json:"-"`      // the bot's row id
	OwnerID  string `json:"-"`
	Kind     string `json:"kind"`
	TargetID int64  `json:"target_id,omitempty"`
	Title    string `json:"title,omitempty"`
	Body     string `json:"body,omitempty"`
	HTML     string `json:"html,omitempty"`
	Data     string `json:"data,omitempty"`
	Level    string `json:"level,omitempty"`
	Group    string `json:"group,omitempty"`
	URL      string `json:"url,omitempty"`
	Copy     string `json:"copy,omitempty"`
	Icon     string `json:"icon,omitempty"`
	// Ciphertext is the end-to-end sealed content; the gateway never reads it.
	// When set, Title/Body/HTML/Copy/Icon/URL/Image are empty (an edit: Data too).
	Ciphertext string `json:"ciphertext,omitempty"`
	OpenMode   string `json:"open,omitempty"`       // "url": tapping the notification opens URL
	Image      string `json:"image,omitempty"`      // https image for the notification and the bubble
	ParseMode  string `json:"parse_mode,omitempty"` // "Markdown": Body is Markdown
	Silent     bool   `json:"silent,omitempty"`     // stored and counted, but no banner
	CollapseID string `json:"id,omitempty"`
	// AllowQueries lets the card's request() call reach the bot.
	AllowQueries bool  `json:"allow_queries,omitempty"`
	CreatedAt    int64 `json:"date"`
	ExpiresAt    int64 `json:"-"`
}

// msgSelect reads messages with their bot's public id.
const msgSelect = `SELECT m.id, b.public_id, m.bot_id, m.owner_id, m.kind, m.target_id, m.title, m.body, m.html, m.data, m.level,
	m.group_key, m.url, m.copy_text, m.icon, m.ciphertext, m.open_mode, m.image, m.parse_mode, m.silent, m.collapse_id, m.allow_queries, m.created_at, m.expires_at
	FROM messages m JOIN bots b ON b.id = m.bot_id`

func scanMessage(row interface{ Scan(...any) error }) (Message, error) {
	var m Message
	err := row.Scan(&m.ID, &m.BotID, &m.BotKey, &m.OwnerID, &m.Kind, &m.TargetID, &m.Title, &m.Body, &m.HTML, &m.Data,
		&m.Level, &m.Group, &m.URL, &m.Copy, &m.Icon, &m.Ciphertext, &m.OpenMode, &m.Image, &m.ParseMode, &m.Silent, &m.CollapseID, &m.AllowQueries, &m.CreatedAt, &m.ExpiresAt)
	if errors.Is(err, sql.ErrNoRows) {
		return m, ErrNotFound
	}
	return m, err
}

func insert(ctx context.Context, tx *sql.Tx, m *Message) error {
	res, err := tx.ExecContext(ctx, `
		INSERT INTO messages (bot_id, owner_id, device_id, kind, target_id, title, body, html, data, level, group_key, url, copy_text, icon, ciphertext, open_mode, image, parse_mode, silent, collapse_id, allow_queries, created_at, expires_at)
		VALUES (?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		m.BotKey, m.OwnerID, m.Kind, m.TargetID, m.Title, m.Body, m.HTML, m.Data, m.Level, m.Group, m.URL, m.Copy, m.Icon,
		m.Ciphertext, m.OpenMode, m.Image, m.ParseMode, m.Silent, m.CollapseID, m.AllowQueries, m.CreatedAt, m.ExpiresAt)
	if err != nil {
		return err
	}
	m.ID, err = res.LastInsertId()
	return err
}

// AddMessage queues a new message from bot. A message with the same collapse
// id from the same bot replaces the earlier ones still in the queue.
func (s *Store) AddMessage(ctx context.Context, bot Bot, m Message, ttl time.Duration) (Message, error) {
	now := s.now()
	m.BotID, m.BotKey, m.OwnerID = bot.ID, bot.Key, bot.OwnerID
	m.Kind = KindMessage
	m.TargetID = 0
	m.CreatedAt = now.UnixMilli()
	m.ExpiresAt = now.Add(ttl).UnixMilli()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return m, err
	}
	defer tx.Rollback()
	if m.CollapseID != "" {
		if _, err := tx.ExecContext(ctx,
			`DELETE FROM messages WHERE bot_id = ? AND collapse_id = ? AND kind = 'message'`, m.BotKey, m.CollapseID); err != nil {
			return m, err
		}
	}
	if err := insert(ctx, tx, &m); err != nil {
		return m, err
	}
	return m, tx.Commit()
}

// Target names the message an edit or delete applies to: by id, or by the
// collapse id given when it was sent.
type Target struct {
	MessageID  int64
	CollapseID string
}

// resolve fills in whichever half of t is missing from the queued message, if
// that message is still queued and belongs to the bot.
func resolve(ctx context.Context, tx *sql.Tx, botID int64, t Target) (Target, error) {
	var q string
	var arg any
	switch {
	case t.MessageID > 0:
		q, arg = `SELECT id, collapse_id FROM messages WHERE bot_id = ? AND kind = 'message' AND id = ?`, t.MessageID
	case t.CollapseID != "":
		q, arg = `SELECT id, collapse_id FROM messages WHERE bot_id = ? AND kind = 'message' AND collapse_id = ? ORDER BY id DESC LIMIT 1`, t.CollapseID
	default:
		return t, errors.New("target needs a message id or a collapse id")
	}
	var r Target
	err := tx.QueryRowContext(ctx, q, botID, arg).Scan(&r.MessageID, &r.CollapseID)
	if errors.Is(err, sql.ErrNoRows) {
		return t, nil // already delivered and cleaned up; the client still has it
	}
	return r, err
}

// EditData queues a change to a message's data and updates the queued copy if
// it is still there.
func (s *Store) EditData(ctx context.Context, bot Bot, t Target, data string, ttl time.Duration) (Message, error) {
	return s.change(ctx, KindEdit, bot, t, data, "", ttl)
}

// EditCiphertext queues an end-to-end encrypted edit. The gateway cannot read
// the new data, so the queued copy of the message is left alone; the device
// applies the edit after the message, in queue order.
func (s *Store) EditCiphertext(ctx context.Context, bot Bot, t Target, ciphertext string, ttl time.Duration) (Message, error) {
	return s.change(ctx, KindEdit, bot, t, "", ciphertext, ttl)
}

// DeleteMessage queues a delete and drops the queued copy if it is still there.
func (s *Store) DeleteMessage(ctx context.Context, bot Bot, t Target, ttl time.Duration) (Message, error) {
	return s.change(ctx, KindDelete, bot, t, "", "", ttl)
}

func (s *Store) change(ctx context.Context, kind string, bot Bot, t Target, data, ciphertext string, ttl time.Duration) (Message, error) {
	now := s.now()
	botID := bot.Key
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Message{}, err
	}
	defer tx.Rollback()
	t, err = resolve(ctx, tx, botID, t)
	if err != nil {
		return Message{}, err
	}
	if t.MessageID > 0 {
		var q string
		var args []any
		if kind == KindEdit && ciphertext != "" {
			q = ""
		} else if kind == KindEdit {
			q, args = `UPDATE messages SET data = ? WHERE id = ? AND bot_id = ? AND kind = 'message'`, []any{data, t.MessageID, botID}
		} else {
			// Earlier edits of a deleted message are moot too.
			q, args = `DELETE FROM messages WHERE bot_id = ? AND (id = ? OR (kind = 'edit' AND target_id = ?))`, []any{botID, t.MessageID, t.MessageID}
		}
		if q != "" {
			if _, err := tx.ExecContext(ctx, q, args...); err != nil {
				return Message{}, err
			}
		}
	}
	m := Message{
		BotID: bot.ID, BotKey: botID, OwnerID: bot.OwnerID, Kind: kind, TargetID: t.MessageID, CollapseID: t.CollapseID, Data: data, Ciphertext: ciphertext,
		CreatedAt: now.UnixMilli(), ExpiresAt: now.Add(ttl).UnixMilli(),
	}
	if err := insert(ctx, tx, &m); err != nil {
		return Message{}, err
	}
	return m, tx.Commit()
}

// GetMessage returns a queued item of the device group.
func (s *Store) GetMessage(ctx context.Context, ownerID string, id int64) (Message, error) {
	return scanMessage(s.db.QueryRowContext(ctx,
		msgSelect+` WHERE m.id = ? AND m.owner_id = ? AND m.expires_at > ?`, id, ownerID, s.ms()))
}

// Sync returns the group's queued items after cursor, oldest first. The cursor
// is the client's own: two devices of a group read the same queue at their own pace.
func (s *Store) Sync(ctx context.Context, ownerID string, cursor int64, limit int) ([]Message, error) {
	rows, err := s.db.QueryContext(ctx,
		msgSelect+` WHERE m.owner_id = ? AND m.id > ? AND m.expires_at > ? ORDER BY m.id LIMIT ?`,
		ownerID, cursor, s.ms(), limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Message{}
	for rows.Next() {
		m, err := scanMessage(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

// ClearResync clears the device's resync flag: it is syncing from cursor 0.
func (s *Store) ClearResync(ctx context.Context, deviceID string) error {
	_, err := s.db.ExecContext(ctx, `UPDATE devices SET resync = 0 WHERE id = ? AND resync <> 0`, deviceID)
	return err
}

// Ack raises the device's watermark to upTo: it has stored every item up to
// and including that id. The watermark never goes down, and is capped at the
// last id ever issued, so a bogus value cannot cover items that do not exist
// yet. It returns how many of the group's items the ack newly covers.
func (s *Store) Ack(ctx context.Context, d Device, upTo int64) (int64, error) {
	var seq int64
	err := s.db.QueryRowContext(ctx, `SELECT COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'messages'), 0)`).Scan(&seq)
	if err != nil {
		return 0, err
	}
	upTo = min(upTo, seq)
	var n int64
	err = s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM messages WHERE owner_id = ? AND id > (SELECT acked_up_to FROM devices WHERE id = ?) AND id <= ?`,
		d.OwnerID, d.ID, upTo).Scan(&n)
	if err != nil {
		return 0, err
	}
	_, err = s.db.ExecContext(ctx, `UPDATE devices SET acked_up_to = ? WHERE id = ? AND acked_up_to < ?`, upTo, d.ID, upTo)
	return n, err
}

// Cleanup deletes expired items and items that every device of the group has
// acked and that are older than ackedKeep. A device that never syncs holds the
// items back until they expire.
func (s *Store) Cleanup(ctx context.Context, ackedKeep time.Duration) (int64, error) {
	now := s.now()
	nowMS := now.UnixMilli()
	cutoffMS := now.Add(-ackedKeep).UnixMilli()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()

	// Delete expired rows via messages_expiry(expires_at).
	res, err := tx.ExecContext(ctx, `DELETE FROM messages WHERE expires_at <= ?`, nowMS)
	if err != nil {
		return 0, err
	}
	total, err := res.RowsAffected()
	if err != nil {
		return 0, err
	}

	// Collect per-owner watermarks only for owners that currently have queued messages.
	rows, err := tx.QueryContext(ctx, `
		SELECT owner_id, MIN(acked_up_to) FROM devices
		WHERE owner_id IN (SELECT DISTINCT owner_id FROM messages)
		GROUP BY owner_id
		HAVING MIN(acked_up_to) > 0`)
	if err != nil {
		return 0, err
	}
	type watermark struct {
		ownerID string
		upTo    int64
	}
	var marks []watermark
	for rows.Next() {
		var w watermark
		if err := rows.Scan(&w.ownerID, &w.upTo); err != nil {
			rows.Close()
			return 0, err
		}
		marks = append(marks, w)
	}
	if err := rows.Close(); err != nil {
		return 0, err
	}
	if err := rows.Err(); err != nil {
		return 0, err
	}

	// Delete acked rows per owner via messages_owner(owner_id, id).
	for _, w := range marks {
		res, err := tx.ExecContext(ctx,
			`DELETE FROM messages WHERE owner_id = ? AND id <= ? AND created_at <= ?`,
			w.ownerID, w.upTo, cutoffMS)
		if err != nil {
			return 0, err
		}
		n, err := res.RowsAffected()
		if err != nil {
			return 0, err
		}
		total += n
	}
	return total, tx.Commit()
}

// PushStillWanted reports whether a push for item msgID is still worth
// retrying: the device exists, still has this push token and a usable one, the
// item is still queued for its group, and the device's watermark has not
// reached it.
func (s *Store) PushStillWanted(ctx context.Context, deviceID, token string, msgID int64) (bool, error) {
	var cur, owner string
	var pushOK bool
	var acked int64
	err := s.db.QueryRowContext(ctx, `SELECT push_token, push_ok, owner_id, acked_up_to FROM devices WHERE id = ?`, deviceID).
		Scan(&cur, &pushOK, &owner, &acked)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if cur != token || !pushOK || msgID <= acked {
		return false, nil
	}
	var n int
	err = s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM messages WHERE id = ? AND owner_id = ? AND expires_at > ?`,
		msgID, owner, s.ms()).Scan(&n)
	return n > 0, err
}
