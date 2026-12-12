(function (root) {
  "use strict";
  function cents(amount) {
    if (typeof amount !== "number" && typeof amount !== "string") return null;
    var v = String(amount).trim(),
      m = /^(\d+)(?:\.(\d+))?$/.exec(v);
    if (!m) return null;
    var n = Math.round(Number(v) * 100);
    return isFinite(n) && n <= 9007199254740991 ? n : null;
  }
  function expiryMillis(value) {
    if (value == null || value === "") return 0;
    var v = String(value).trim(),
      sql = /^(\d{4}-\d\d-\d\d)(?:[ T](\d\d:\d\d:\d\d))?$/.exec(v);
    return Date.parse(
      sql ? sql[1] + "T" + (sql[2] || "00:00:00") + "+08:00" : v
    );
  }
  function entitled(info, now) {
    if (info.noticeOnly === true) return false;
    if (
      info["class"] == null ||
      String(info["class"]).trim() === "" ||
      !isFinite(Number(info["class"]))
    )
      return null;
    if (Number(info["class"]) <= 0) return false;
    if (info.class_expire == null || info.class_expire === "") return true;
    var expiry = expiryMillis(info.class_expire);
    return isFinite(expiry) ? expiry > now : null;
  }
  // Persist only the phase for the current origin/account. Do not persist payment content or profile JSON.
  function advance(phase, balance, active) {
    if (active === null || balance === null) return { phase: phase };
    if (active) return { phase: "active" };
    if (balance === 0)
      return { phase: "waiting", ask: phase !== "waiting" ? "recharge" : null };
    if (phase === "waiting") return { phase: "funded", ask: "buy" };
    return { phase: "funded" };
  }
  function decode(text) {
    var bytes = atob(text.trim()),
      key = "RocketMaker",
      s = [],
      i,
      j = 0,
      t,
      result = "";
    for (i = 0; i < 256; i++) s[i] = i;
    for (i = 0; i < 256; i++) {
      j = (j + s[i] + key.charCodeAt(i % key.length)) & 255;
      t = s[i];
      s[i] = s[j];
      s[j] = t;
    }
    i = 0;
    j = 0;
    for (var p = 0; p < bytes.length; p++) {
      i = (i + 1) & 255;
      j = (j + s[i]) & 255;
      t = s[i];
      s[i] = s[j];
      s[j] = t;
      var b = bytes.charCodeAt(p) ^ s[(s[i] + s[j]) & 255];
      result += "%" + ("0" + b.toString(16)).slice(-2);
    }
    return JSON.parse(decodeURIComponent(result));
  }
  root.accountFlow = {
    cents: cents,
    entitled: entitled,
    expiryMillis: expiryMillis,
    advance: advance,
    decode: decode
  };
})(typeof window === "undefined" ? module.exports : window);
