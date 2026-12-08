// Package config reads the gateway's settings from the environment.
package config

import (
	"fmt"
	"log/slog"
	"net/netip"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/evumi/honk/gateway/internal/api"
)

// Config holds every setting the gateway reads at start-up.
type Config struct {
	Addr       string        // HONK_ADDR, default ":8080"
	DBPath     string        // HONK_DB, default "./data/honk.db"
	MessageTTL time.Duration // HONK_MESSAGE_TTL, default 168h (7 days)
	AckedKeep  time.Duration // HONK_ACKED_KEEP, default 24h: items every device of a group has acked are kept this long
	DeviceGC   time.Duration // HONK_DEVICE_GC, default 2160h (90 days): devices with a dead push token and no request for this long are deleted; 0 or off turns it off (DeviceGC 0)
	SendRate   float64       // HONK_SEND_RATE, messages per second per bot, default 10
	SendBurst  int           // HONK_SEND_BURST, default 60

	RegisterPerHour  float64 // HONK_REGISTER_PER_HOUR: device registrations per client IP, default 10
	MaxBotsPerDevice int     // HONK_MAX_BOTS_PER_DEVICE, default 100; counted per device group

	MetricsAddr string // HONK_METRICS_ADDR: listen address of /metrics; empty (default) turns it off
	RegisterKey string // HONK_REGISTER_KEY: when set, device registration must send the same register_key
	LogFormat   string // HONK_LOG_FORMAT: text (default) or json
	LogLevel    string // HONK_LOG_LEVEL: debug, info (default), warn or error; debug also logs every request

	PushQueue   int // HONK_PUSH_QUEUE: pushes that may wait, default 1024
	PushWorkers int // HONK_PUSH_WORKERS: concurrent pushes, default 16

	RelayURL            string  // HONK_RELAY_URL: relay for a platform without direct credentials; "off" disables it
	RelayServe          bool    // HONK_RELAY_SERVE: act as a push relay for other gateways
	PushContent         string  // HONK_PUSH_CONTENT: full or none; empty = full for direct pushes, none for the relay
	RelayRate           float64 // HONK_RELAY_RATE: pushes per second per relayed gateway, default 10
	RelayBurst          int     // HONK_RELAY_BURST, default 100
	RelayTokenPerMinute int     // HONK_RELAY_TOKEN_PER_MINUTE: pushes per push token, default 60
	// WebhookAllowPrivate (HONK_WEBHOOK_ALLOW_PRIVATE=true) lets bots set
	// webhooks on loopback, private and link-local addresses. Default false.
	WebhookAllowPrivate bool
	// Site (HONK_SITE) serves the landing page at / and the API docs at
	// /docs. Default true.
	Site bool
	// CanonicalURL (HONK_CANONICAL_URL) is the primary origin (e.g.
	// https://honk.evumi.dev) that RedirectHosts redirect web page visits to.
	CanonicalURL string
	// RedirectHosts (HONK_REDIRECT_HOSTS): comma-separated legacy hostnames
	// (e.g. honk.bunship.site) whose GET/HEAD visits to /, /docs and /privacy
	// redirect permanently (308) to CanonicalURL while API/bot routes stay
	// served directly for backward compatibility.
	RedirectHosts []string

	// TrustedProxies (HONK_TRUSTED_PROXIES): comma-separated CIDRs whose
	// X-Forwarded-For / X-Real-IP are believed for per-IP limits. Empty means
	// loopback and private ranges; "none" trusts no one.
	TrustedProxies []netip.Prefix

	APNs APNs
	FCM  FCM
}

// Push routes of a platform, as /v1/info reports them.
const (
	RouteDirect = "direct"
	RouteRelay  = "relay"
	RouteOff    = "off"
)

// PushRoute says how pushes to a platform ("ios" or "android") leave this
// gateway: direct with its own credentials, through the relay, or not at all.
// A gateway that serves a relay never uses one, so two relays cannot loop.
func (c Config) PushRoute(platform string) string {
	direct := c.APNs.KeyFile != ""
	if platform == "android" {
		direct = c.FCM.CredentialsFile != ""
	}
	switch {
	case direct:
		return RouteDirect
	case c.RelayServe || c.RelayURL == "off":
		return RouteOff
	}
	return RouteRelay
}

// BareFor reports whether pushes on a route leave out the banner text.
func (c Config) BareFor(route string) bool {
	switch c.PushContent {
	case "full":
		return false
	case "none":
		return true
	}
	return route == RouteRelay
}

// APNs is token-based (.p8) authentication for Apple Push Notification service.
// Push to iOS is off when KeyFile is empty.
type APNs struct {
	KeyFile string // HONK_APNS_KEY_FILE: path to AuthKey_XXXX.p8
	KeyID   string // HONK_APNS_KEY_ID
	TeamID  string // HONK_APNS_TEAM_ID
	Topic   string // HONK_APNS_TOPIC: the app's bundle ID
	Sandbox bool   // HONK_APNS_SANDBOX: use the development gateway
}

// FCM uses the HTTP v1 API with a service account. Push to Android is off when
// CredentialsFile is empty.
type FCM struct {
	CredentialsFile string // HONK_FCM_CREDENTIALS_FILE: service account JSON
}

// officialRelayURL is the relay run by the Honk project.
const officialRelayURL = "https://honk.evumi.dev/"

// Load reads the configuration from the environment.
func Load() (Config, error) {
	c := Config{
		Addr:                env("HONK_ADDR", ":8080"),
		DBPath:              env("HONK_DB", "./data/honk.db"),
		SendRate:            10,
		SendBurst:           60,
		RegisterPerHour:     10,
		MaxBotsPerDevice:    100,
		MetricsAddr:         os.Getenv("HONK_METRICS_ADDR"),
		RegisterKey:         os.Getenv("HONK_REGISTER_KEY"),
		LogFormat:           env("HONK_LOG_FORMAT", "text"),
		LogLevel:            env("HONK_LOG_LEVEL", "info"),
		PushQueue:           1024,
		PushWorkers:         16,
		RelayURL:            env("HONK_RELAY_URL", officialRelayURL),
		PushContent:         os.Getenv("HONK_PUSH_CONTENT"),
		RelayRate:           10,
		RelayBurst:          100,
		RelayTokenPerMinute: 60,
		Site:                true,
		APNs: APNs{
			KeyFile: os.Getenv("HONK_APNS_KEY_FILE"),
			KeyID:   os.Getenv("HONK_APNS_KEY_ID"),
			TeamID:  os.Getenv("HONK_APNS_TEAM_ID"),
			Topic:   os.Getenv("HONK_APNS_TOPIC"),
		},
		FCM: FCM{CredentialsFile: os.Getenv("HONK_FCM_CREDENTIALS_FILE")},
	}
	var err error
	if c.MessageTTL, err = duration("HONK_MESSAGE_TTL", 7*24*time.Hour); err != nil {
		return c, err
	}
	if c.AckedKeep, err = duration("HONK_ACKED_KEEP", 24*time.Hour); err != nil {
		return c, err
	}
	switch v := os.Getenv("HONK_DEVICE_GC"); v {
	case "0", "off":
		c.DeviceGC = 0 // never collect devices
	default:
		if c.DeviceGC, err = duration("HONK_DEVICE_GC", 2160*time.Hour); err != nil {
			return c, fmt.Errorf("%w (or 0/off to turn it off)", err)
		}
	}
	if c.TrustedProxies, err = api.ParseTrustedProxies(os.Getenv("HONK_TRUSTED_PROXIES")); err != nil {
		return c, fmt.Errorf("HONK_TRUSTED_PROXIES: %w", err)
	}
	if v := os.Getenv("HONK_SEND_RATE"); v != "" {
		if c.SendRate, err = strconv.ParseFloat(v, 64); err != nil || c.SendRate <= 0 {
			return c, fmt.Errorf("HONK_SEND_RATE: want a positive number, got %q", v)
		}
	}
	if v := os.Getenv("HONK_SEND_BURST"); v != "" {
		if c.SendBurst, err = strconv.Atoi(v); err != nil || c.SendBurst <= 0 {
			return c, fmt.Errorf("HONK_SEND_BURST: want a positive integer, got %q", v)
		}
	}
	if v := os.Getenv("HONK_REGISTER_PER_HOUR"); v != "" {
		if c.RegisterPerHour, err = strconv.ParseFloat(v, 64); err != nil || c.RegisterPerHour <= 0 {
			return c, fmt.Errorf("HONK_REGISTER_PER_HOUR: want a positive number, got %q", v)
		}
	}
	if v := os.Getenv("HONK_MAX_BOTS_PER_DEVICE"); v != "" {
		if c.MaxBotsPerDevice, err = strconv.Atoi(v); err != nil || c.MaxBotsPerDevice <= 0 {
			return c, fmt.Errorf("HONK_MAX_BOTS_PER_DEVICE: want a positive integer, got %q", v)
		}
	}
	if v := os.Getenv("HONK_PUSH_QUEUE"); v != "" {
		if c.PushQueue, err = strconv.Atoi(v); err != nil || c.PushQueue <= 0 {
			return c, fmt.Errorf("HONK_PUSH_QUEUE: want a positive integer, got %q", v)
		}
	}
	if v := os.Getenv("HONK_PUSH_WORKERS"); v != "" {
		if c.PushWorkers, err = strconv.Atoi(v); err != nil || c.PushWorkers <= 0 {
			return c, fmt.Errorf("HONK_PUSH_WORKERS: want a positive integer, got %q", v)
		}
	}
	if v := os.Getenv("HONK_WEBHOOK_ALLOW_PRIVATE"); v != "" {
		if c.WebhookAllowPrivate, err = strconv.ParseBool(v); err != nil {
			return c, fmt.Errorf("HONK_WEBHOOK_ALLOW_PRIVATE: %w", err)
		}
	}
	if v := os.Getenv("HONK_SITE"); v != "" {
		if c.Site, err = strconv.ParseBool(v); err != nil {
			return c, fmt.Errorf("HONK_SITE: %w", err)
		}
	}
	if v := strings.TrimSpace(os.Getenv("HONK_CANONICAL_URL")); v != "" {
		u, err := url.Parse(v)
		if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Hostname() == "" || u.User != nil || (u.Path != "" && u.Path != "/") || u.RawQuery != "" || u.Fragment != "" {
			return c, fmt.Errorf("HONK_CANONICAL_URL: want an http(s) origin without path or query, got %q", v)
		}
		c.CanonicalURL = strings.ToLower(u.Scheme) + "://" + strings.ToLower(u.Host)
	}
	if v := os.Getenv("HONK_REDIRECT_HOSTS"); v != "" {
		hosts, err := parseRedirectHosts(v)
		if err != nil {
			return c, fmt.Errorf("HONK_REDIRECT_HOSTS: %w", err)
		}
		c.RedirectHosts = hosts
	}
	if len(c.RedirectHosts) > 0 {
		if c.CanonicalURL == "" {
			return c, fmt.Errorf("HONK_REDIRECT_HOSTS requires HONK_CANONICAL_URL")
		}
		cu, _ := url.Parse(c.CanonicalURL)
		canonicalHost := strings.ToLower(strings.TrimSuffix(cu.Hostname(), "."))
		for _, h := range c.RedirectHosts {
			if h == canonicalHost {
				return c, fmt.Errorf("HONK_REDIRECT_HOSTS: %q matches HONK_CANONICAL_URL host (would loop)", h)
			}
		}
	}
	if v := os.Getenv("HONK_APNS_SANDBOX"); v != "" {
		if c.APNs.Sandbox, err = strconv.ParseBool(v); err != nil {
			return c, fmt.Errorf("HONK_APNS_SANDBOX: %w", err)
		}
	}
	if v := os.Getenv("HONK_RELAY_SERVE"); v != "" {
		if c.RelayServe, err = strconv.ParseBool(v); err != nil {
			return c, fmt.Errorf("HONK_RELAY_SERVE: %w", err)
		}
	}
	if v := os.Getenv("HONK_RELAY_RATE"); v != "" {
		if c.RelayRate, err = strconv.ParseFloat(v, 64); err != nil || c.RelayRate <= 0 {
			return c, fmt.Errorf("HONK_RELAY_RATE: want a positive number, got %q", v)
		}
	}
	if v := os.Getenv("HONK_RELAY_BURST"); v != "" {
		if c.RelayBurst, err = strconv.Atoi(v); err != nil || c.RelayBurst <= 0 {
			return c, fmt.Errorf("HONK_RELAY_BURST: want a positive integer, got %q", v)
		}
	}
	if v := os.Getenv("HONK_RELAY_TOKEN_PER_MINUTE"); v != "" {
		if c.RelayTokenPerMinute, err = strconv.Atoi(v); err != nil || c.RelayTokenPerMinute <= 0 {
			return c, fmt.Errorf("HONK_RELAY_TOKEN_PER_MINUTE: want a positive integer, got %q", v)
		}
	}
	if c.PushContent != "" && c.PushContent != "full" && c.PushContent != "none" {
		return c, fmt.Errorf("HONK_PUSH_CONTENT: want full or none, got %q", c.PushContent)
	}
	if c.RelayURL != "off" {
		u, err := url.Parse(c.RelayURL)
		if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" {
			return c, fmt.Errorf("HONK_RELAY_URL: want an http(s) URL or off, got %q", c.RelayURL)
		}
	}
	if c.LogFormat != "text" && c.LogFormat != "json" {
		return c, fmt.Errorf("HONK_LOG_FORMAT: want text or json, got %q", c.LogFormat)
	}
	if _, err := ParseLevel(c.LogLevel); err != nil {
		return c, fmt.Errorf("HONK_LOG_LEVEL: %w", err)
	}
	if c.APNs.KeyFile != "" && (c.APNs.KeyID == "" || c.APNs.TeamID == "" || c.APNs.Topic == "") {
		return c, fmt.Errorf("HONK_APNS_KEY_FILE is set: HONK_APNS_KEY_ID, HONK_APNS_TEAM_ID and HONK_APNS_TOPIC are required too")
	}
	if c.RelayServe && c.APNs.KeyFile == "" && c.FCM.CredentialsFile == "" {
		return c, fmt.Errorf("HONK_RELAY_SERVE needs push credentials for at least one platform (HONK_APNS_KEY_FILE or HONK_FCM_CREDENTIALS_FILE): a relay with nothing to send through is useless")
	}
	return c, nil
}

// ParseLevel maps debug, info, warn or error to a slog level.
func ParseLevel(v string) (slog.Level, error) {
	var l slog.Level
	if err := l.UnmarshalText([]byte(v)); err != nil {
		return l, fmt.Errorf("want debug, info, warn or error, got %q", v)
	}
	return l, nil
}

func env(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

func parseRedirectHosts(raw string) ([]string, error) {
	seen := map[string]struct{}{}
	var out []string
	for _, part := range strings.Split(raw, ",") {
		h := strings.ToLower(strings.TrimSuffix(strings.TrimSpace(part), "."))
		if h == "" {
			continue
		}
		if strings.ContainsAny(h, " \t/:?#@") {
			return nil, fmt.Errorf("want bare hostname without scheme or port, got %q", part)
		}
		u, err := url.Parse("https://" + h)
		if err != nil || u.Hostname() == "" || u.Port() != "" || u.Hostname() != h {
			return nil, fmt.Errorf("invalid hostname %q", part)
		}
		if _, dup := seen[h]; !dup {
			seen[h] = struct{}{}
			out = append(out, h)
		}
	}
	return out, nil
}

func duration(key string, def time.Duration) (time.Duration, error) {
	v := os.Getenv(key)
	if v == "" {
		return def, nil
	}
	d, err := time.ParseDuration(v)
	if err != nil || d <= 0 {
		return 0, fmt.Errorf("%s: want a positive duration such as 168h, got %q", key, v)
	}
	return d, nil
}
