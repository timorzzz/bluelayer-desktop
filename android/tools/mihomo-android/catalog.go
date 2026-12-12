package route

import (
	"net/url"
	"regexp"
	"strings"
)

// Anonymous title pages embed the requesting country's ID and per-title availability.
// Read just those fields. The bootstrap also contains JavaScript escapes, so it is not JSON.
var catalogKey = regexp.MustCompile(`"(requestCountry|metaData)"\s*:\s*\{`)
var countryID = regexp.MustCompile(`"id"\s*:\s*"([A-Z]{2})"`)
var nextPage = regexp.MustCompile(`"nextPage"\s*:\s*"([^"]+)"`)
var availableField = regexp.MustCompile(`"isAvailable"\s*:\s*(true|false)\b`)
var originalField = regexp.MustCompile(`"isOriginal"\s*:\s*(true|false)\b`)
var unescapeSlash = strings.NewReplacer(`\x2F`, "/", `\x2f`, "/", `\u002F`, "/", `\u002f`, "/", `\/`, "/")

type titleResult struct {
	region                    string
	known, available, blocked bool
}

// Keep only top-level fields of this object. Other titles and locale lists can contain IDs.
func flatObject(s string) string {
	if len(s) > 65536 {
		s = s[:65536]
	}
	var b strings.Builder
	depth := 0
	for i := 0; i < len(s); {
		switch s[i] {
		case '"':
			start := i
			i++
			for i < len(s) {
				if s[i] == '\\' {
					i += 2
					continue
				}
				i++
				if s[i-1] == '"' {
					break
				}
			}
			if i > len(s) {
				return ""
			}
			if depth == 0 {
				b.WriteString(s[start:i])
			}
		case '{', '[':
			depth++
			i++
		case '}', ']':
			if depth == 0 {
				return b.String()
			}
			depth--
			i++
		default:
			if depth == 0 {
				b.WriteByte(s[i])
			}
			i++
		}
	}
	return b.String()
}

func catalogTitle(body, id string, original bool) titleResult {
	var result titleResult
	for _, ix := range catalogKey.FindAllStringSubmatchIndex(body, -1) {
		text := flatObject(body[ix[1]:])
		if body[ix[2]:ix[3]] == "requestCountry" {
			if m := countryID.FindStringSubmatch(text); m != nil {
				result.region = m[1]
			}
			continue
		}
		next, avail, kind := nextPage.FindStringSubmatch(text), availableField.FindStringSubmatch(text), originalField.FindStringSubmatch(text)
		if next == nil || avail == nil || kind == nil || ((kind[1] == "true") != original) {
			continue
		}
		u, err := url.Parse(unescapeSlash.Replace(next[1]))
		if err != nil || u.Scheme != "https" || u.Host != "www.netflix.com" || !strings.HasSuffix(u.Path, "/title/"+id) {
			continue
		}
		result.known = true
		result.available = avail[1] == "true"
	}
	return result
}

func catalogStatus(licensed, original titleResult) (state, region string) {
	region = licensed.region
	if region == "" {
		region = original.region
	} else if original.region != "" && region != original.region {
		return "unknown", ""
	}
	switch {
	case licensed.known && licensed.available:
		state = "catalog"
	case original.known && original.available:
		state = "original"
	case licensed.blocked && original.blocked:
		state = "blocked"
	case licensed.known && original.known:
		state = "titles-unavailable"
	default:
		state = "unknown"
	}
	return
}
