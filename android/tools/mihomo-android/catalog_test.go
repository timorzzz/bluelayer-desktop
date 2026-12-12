package route

import "testing"

func TestCatalogEvidence(t *testing.T) {
	const id = "70143836"
	body := `"metaData":{"isAvailable":true,"isOriginal":false,"nextPage":"https:\x2F\x2Fwww.netflix.com\x2Ftitle\x2F70143836"},"requestCountry":{"supportedLocales":[{"id":"DE"}],"id":"JP"}`
	target := catalogTitle(body, id, false)
	if !target.known || !target.available || target.region != "JP" {
		t.Fatalf("target: %+v", target)
	}
	if other := catalogTitle(body, "80057281", true); other.known || other.region != "JP" {
		t.Fatalf("unrelated title evidence: %+v", other)
	}
	missing := catalogTitle(`{"language":"en-US","metaData":{"isAvailable":true,"isOriginal":false}}`, id, false)
	if missing.known || missing.region != "" {
		t.Fatal("generic page was treated as a catalog")
	}
	cases := []struct {
		a, b          titleResult
		state, region string
	}{
		{target, titleResult{}, "catalog", "JP"},
		{titleResult{known: true, region: "KR"}, titleResult{known: true, available: true, region: "KR"}, "original", "KR"},
		{titleResult{known: true}, titleResult{known: true}, "titles-unavailable", ""},
		{titleResult{blocked: true}, titleResult{blocked: true}, "blocked", ""},
		{titleResult{}, titleResult{}, "unknown", ""},
		{titleResult{region: "KR"}, titleResult{region: "US", known: true, available: true}, "unknown", ""},
	}
	for _, c := range cases {
		if state, region := catalogStatus(c.a, c.b); state != c.state || region != c.region {
			t.Fatalf("want %s/%s, got %s/%s", c.state, c.region, state, region)
		}
	}
}
