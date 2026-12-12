// The panel creates both AlphaPay and CyberPay orders with an eight-hex-digit pid.
// Its POST /payment/status only reads that order; payment initiation stays in the portal.
(function () {
  "use strict";
  var key = "bluelayer:pending-deposit:v1", lifetime = 30 * 60 * 1000;
  var current = null, timer = 0, request = null, confirmedAt = 0;
  function save(value) {
    current = value;
    confirmedAt = 0;
    clearTimeout(timer);
    timer = 0;
    if (request) { var old = request; request = null; old.abort(); }
    try {
      if (value) localStorage.setItem(key, JSON.stringify(value));
      else localStorage.removeItem(key);
    } catch (ignored) {}
  }
  try {
    var stored = JSON.parse(localStorage.getItem(key));
    if (stored && typeof stored.owner === "string" && /^[a-f0-9]{8}$/i.test(stored.pid) &&
        stored.until > Date.now() && stored.until <= Date.now() + lifetime) current = stored;
    else localStorage.removeItem(key);
  } catch (ignored) {}
  window.depositWatch = function (state, refreshAccount) {
    function poll() {
      clearTimeout(timer);
      timer = 0;
      if (!current || !state().owner || state().paused || request) return;
      var order = current;
      if (order.until <= Date.now() || order.owner !== state().owner) { save(null); return; }
      if (confirmedAt) return;
      var x = new XMLHttpRequest();
      request = x;
      x.open("POST", "/payment/status", true);
      x.timeout = 9000;
      x.setRequestHeader("Content-Type", "application/x-www-form-urlencoded");
      x.onloadend = function () {
        if (request !== x || current !== order) return;
        request = null;
        if (order.until <= Date.now()) { save(null); return; }
        if (state().paused || state().owner !== order.owner) return;
        if (x.status === 200) {
          try { var r = JSON.parse(x.responseText); if (r.ret === 1 && r.result === true) confirmedAt = Date.now(); }
          catch (ignored) {}
        }
        if (confirmedAt) refreshAccount();
        else timer = setTimeout(poll, 4500);
      };
      x.send("pid=" + encodeURIComponent(order.pid));
    }
    return {
      record: function (owner, ticket, pid, balance) {
        if (!owner || !/^[a-f0-9]{8}$/i.test(pid)) return;
        if (!current || current.pid !== pid || current.owner !== owner)
          save({owner: owner, ticket: ticket, pid: pid, balance: balance, until: Date.now() + lifetime});
        poll();
      },
      order: function (owner) {
        if (current && (current.owner !== owner || current.until <= Date.now())) save(null);
        return current;
      },
      paid: function () { return confirmedAt; },
      clear: function () { save(null); },
      pause: function () { clearTimeout(timer); timer = 0; if (request) { var x = request; request = null; x.abort(); } },
      resume: poll,
      // An ordinary account refresh must not reschedule an already pending read.
      ensure: function () { if (!request && !confirmedAt && !timer) poll(); },
      retryBalance: function () {
        clearTimeout(timer);
        timer = setTimeout(function () { timer = 0; if (current && current.until <= Date.now()) save(null);
          else if (!state().paused && confirmedAt) refreshAccount(); }, 4500);
      }
    };
  };
})();
