//go:build android

package route

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/netip"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"github.com/metacubex/chi"
	"github.com/metacubex/chi/render"
	"github.com/metacubex/http"
	"github.com/metacubex/http/httptrace"
	"github.com/metacubex/mihomo/component/ca"
	C "github.com/metacubex/mihomo/constant"
	"github.com/metacubex/mihomo/tunnel"
)

func registerLineDiagnostics(r *chi.Mux) {
	r.Post("/bluelayer/latency", lineDiagnostic(measureLine))
	r.Post("/bluelayer/exit", lineDiagnostic(inspectExit))
	r.Post("/bluelayer/catalog", lineDiagnostic(inspectCatalog))
}

type diagnostic func(context.Context, *http.Client) any

// Requests have fixed destinations and are pinned to the named outbound even in rule mode.
// A fresh connection must be dialed through that same outbound after a keep-alive expires.
func lineDiagnostic(check diagnostic) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var s struct {
			Name string `json:"name"`
		}
		if json.NewDecoder(io.LimitReader(r.Body, 8192)).Decode(&s) != nil {
			w.WriteHeader(400)
			return
		}
		proxy, ok := tunnel.Proxies()[s.Name]
		if !ok {
			w.WriteHeader(404)
			return
		}
		config, err := ca.GetTLSConfig(ca.Option{})
		if err != nil {
			w.WriteHeader(503)
			return
		}
		tr := &http.Transport{TLSClientConfig: config, TLSHandshakeTimeout: 5 * time.Second, MaxIdleConnsPerHost: 1,
			DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
				host, port, err := net.SplitHostPort(address)
				if err != nil || port != "443" {
					return nil, errors.New("invalid diagnostic destination")
				}
				return proxy.DialContext(ctx, &C.Metadata{NetWork: C.TCP, Type: C.HTTP, Host: host, DstPort: 443})
			}}
		defer tr.CloseIdleConnections()
		client := &http.Client{Transport: tr, CheckRedirect: func(req *http.Request, via []*http.Request) error {
			// Only Netflix can add its own country/language prefix to a title path.
			if len(via) > 3 || via[0].URL.Host != "www.netflix.com" || req.URL.Scheme != "https" || req.URL.Host != via[0].URL.Host ||
				req.URL.User != nil || !strings.HasSuffix(req.URL.Path, via[0].URL.Path) {
				return http.ErrUseLastResponse
			}
			return nil
		}}
		render.JSON(w, r, check(r.Context(), client))
	}
}

const latencyURL = "https://www.gstatic.com/generate_204"

func warmSample(parent context.Context, c *http.Client) int {
	ctx, cancel := context.WithTimeout(parent, 5*time.Second)
	defer cancel()
	// GotConn runs after the proxy connection and destination TLS are ready. This holds
	// even when the server closes an idle connection and the next sample must reconnect.
	base := time.Now()
	var start, first atomic.Int64
	trace := &httptrace.ClientTrace{
		GotConn:              func(httptrace.GotConnInfo) { start.Store(time.Since(base).Nanoseconds() + 1); first.Store(0) },
		GotFirstResponseByte: func() { first.Store(time.Since(base).Nanoseconds() + 1) },
	}
	req, err := http.NewRequestWithContext(httptrace.WithClientTrace(ctx, trace), http.MethodGet, latencyURL, nil)
	if err != nil {
		return -1
	}
	resp, err := c.Do(req)
	if err != nil {
		return -1
	}
	resp.Body.Close()
	begin, end := start.Load(), first.Load()
	if resp.StatusCode != 204 || begin == 0 || end < begin {
		return -1
	}
	ms := int(time.Duration(end-begin) / time.Millisecond)
	if ms < 1 {
		return 1
	}
	return ms
}

func measureLine(ctx context.Context, c *http.Client) any {
	best, count := -1, 0
	for i := 0; i < 2 && ctx.Err() == nil; i++ {
		if n := warmSample(ctx, c); n > 0 {
			count++
			if best < 0 || n < best {
				best = n
			}
		}
	}
	return render.M{"delay": best, "samples": count}
}

func readDiagnostic(parent context.Context, c *http.Client, target string, limit int64, timeout time.Duration) (int, []byte) {
	ctx, cancel := context.WithTimeout(parent, timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return 0, nil
	}
	req.Header.Set("Accept-Language", "en-US,en;q=0.8")
	req.Header.Set("User-Agent", "Bluelayer/0.2 (Android TV; diagnostics)")
	resp, err := c.Do(req)
	if err != nil {
		return 0, nil
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return resp.StatusCode, nil
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil || int64(len(body)) > limit {
		return 0, nil
	}
	return 200, body
}

func inspectExit(ctx context.Context, c *http.Client) any {
	var partial render.M
	for _, target := range []string{"https://ipwho.is/", "https://ipinfo.io/json", "https://api.ipify.org/?format=json"} {
		code, body := readDiagnostic(ctx, c, target, 65536, 5*time.Second)
		if code != 200 {
			continue
		}
		var g struct {
			IP, Country, City, Loc string
			Code                   string `json:"country_code"`
			Latitude, Longitude    *float64
		}
		if json.Unmarshal(body, &g) != nil {
			continue
		}
		ip, err := netip.ParseAddr(g.IP)
		if err != nil || !ip.IsGlobalUnicast() || ip.IsPrivate() {
			continue
		}
		if g.Code == "" && len(g.Country) == 2 {
			g.Code = g.Country
		}
		out := render.M{"ip": ip.String(), "country": g.Country, "code": strings.ToUpper(g.Code), "city": g.City}
		if pair := strings.Split(g.Loc, ","); len(pair) == 2 {
			lat, e1 := strconv.ParseFloat(pair[0], 64)
			lon, e2 := strconv.ParseFloat(pair[1], 64)
			if e1 == nil && e2 == nil {
				g.Latitude = &lat
				g.Longitude = &lon
			}
		}
		if g.Latitude != nil && g.Longitude != nil && *g.Latitude >= -90 && *g.Latitude <= 90 && *g.Longitude >= -180 && *g.Longitude <= 180 {
			out["lat"] = *g.Latitude
			out["lon"] = *g.Longitude
		}
		if g.Code != "" || g.Country != "" || g.City != "" {
			return out
		}
		partial = out
	}
	if partial != nil {
		return partial
	}
	return render.M{"unavailable": true}
}

func inspectCatalog(ctx context.Context, c *http.Client) any {
	get := func(id string, original bool) titleResult {
		status, body := readDiagnostic(ctx, c, "https://www.netflix.com/title/"+id, 4<<20, 9*time.Second)
		if status != 200 {
			return titleResult{blocked: status == 403 || status == 451}
		}
		return catalogTitle(string(body), id, original)
	}
	licensed := get("70143836", false)
	var original titleResult
	if !licensed.available && ctx.Err() == nil {
		original = get("80057281", true)
	}
	state, region := catalogStatus(licensed, original)
	return render.M{"state": state, "region": region}
}
