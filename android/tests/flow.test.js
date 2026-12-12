"use strict";
const assert = require("node:assert/strict");
const { cents, entitled, advance } =
  require("../src/main/assets/flow.js").accountFlow;
const now = Date.parse("2026-12-11T16:00:00Z");
assert.equal(cents("0.00"), 0);
assert.equal(cents("19.90"), 1990);
for (const v of [undefined, null, "", "NaN", -1, "oops", Infinity])
  assert.equal(cents(v), null);
assert.equal(entitled({ class: 0 }, now), false);
assert.equal(
  entitled({ class: 1, class_expire: "2026-12-12 00:00:00" }, now),
  false,
);
assert.equal(
  entitled({ class: "2", class_expire: "2026-12-12 00:00:01" }, now),
  true,
);
assert.equal(entitled({ class: "1", class_expire: "not-a-date" }, now), null);
assert.equal(entitled({}, now), null);
assert.equal(entitled({ class: 1, noticeOnly: true }, now), false);
assert.equal(advance("", 0, false).ask, "recharge");
assert.equal(advance("waiting", 0, false).ask, null);
assert.equal(advance("waiting", 900, false).ask, "buy");
assert.equal(advance("waiting", null, false).phase, "waiting");
assert.equal(advance("waiting", 0, null).phase, "waiting");
assert.equal(advance("waiting", 900, true).ask, undefined);
assert.equal(advance("funded", 900, false).ask, undefined);
assert.equal(advance("", 900, false).ask, undefined);
assert.equal(advance("funded", 0, false).ask, "recharge");
assert.equal(advance("active", 0, true).ask, undefined);
console.log("Account state transitions passed.");
