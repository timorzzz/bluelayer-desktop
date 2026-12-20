// Evaluated only in a panel checkout document. The host owns session checks
// and account refresh. Never initiate a payment or pass page data to the host.
(function (kind, origin, path, notify) {
  "use strict";
  const page = location.pathname;
  const recharge = kind === "recharge";
  const aliases = recharge ? ["/user/code", "/user/clientcode"] : ["/user/shop", "/user/clientshop"];
  function current() {
    return window === window.top && location.origin === origin && location.pathname === page;
  }
  if (!current() || !origin.startsWith("https://") || (!recharge && kind !== "purchase") ||
      (page !== path && !aliases.includes(page)) || window.__bluelayerCheckoutObserved) return;
  window.__bluelayerCheckoutObserved = true;

  let order = "";
  function match(method, target) {
    if (!current() || String(method).toUpperCase() !== "POST") return;
    const url = new URL(target, document.baseURI);
    if (url.origin !== origin || url.username || url.password) return;
    if (recharge ? !["/user/code", "/user/payment/purchase", "/payment/status"].includes(url.pathname)
                 : url.pathname !== "/user/buy") return;
    url.hash = "";
    return { url: url.href, path: url.pathname };
  }

  // Only read the pid field of an existing status request, never a request stream.
  function trackStatus(request, body) {
    if (!order || !request || request.path !== "/payment/status" || !body) return;
    const form = typeof body === "string" ? new URLSearchParams(body) : body;
    if (typeof form.getAll !== "function") return;
    const ids = form.getAll("pid");
    if (ids.length === 1 && ids[0] === order) request.pid = order;
  }

  function receipt(request, reply) {
    if (!current() || !reply || typeof reply !== "object") return;
    const success = reply.ret === 1 || reply.ret === "1";
    switch (request.path) {
      case "/user/buy":
        if (success) notify("purchase");
        break;
      case "/user/code":
        if (success && typeof reply.msg === "string" && /^充值成功，充值的金额为\d+(?:\.\d+)?元。$/.test(reply.msg))
          notify("cash");
        break;
      case "/user/payment/purchase": {
        const qr = (reply.ret === 0 || reply.ret === "0") && typeof reply.qrcode === "string" && reply.qrcode.trim();
        const link = success && typeof reply.url === "string" && reply.url.trim();
        if ((qr || link) && typeof reply.pid === "string" && /^[a-f0-9]{8}$/i.test(reply.pid) && reply.pid !== order) {
          order = reply.pid;
          notify("order:" + order);
        }
        break;
      }
      case "/payment/status":
        if (order && request.pid === order && reply.ret === 1 && reply.result === true) {
          order = "";
          notify("paid:" + request.pid);
        }
    }
  }

  if (window.XMLHttpRequest) {
    const proto = window.XMLHttpRequest.prototype;
    const open = proto.open, send = proto.send;
    const requests = new WeakMap();
    function onLoad() {
      const request = requests.get(this);
      requests.delete(this);
      if (!request || !current() || this.status < 200 || this.status >= 300 || this.responseURL !== request.url) return;
      try {
        receipt(request, this.responseType === "json" ? this.response : JSON.parse(this.responseText));
      } catch (_) { /* Non-JSON and inaccessible responses do not carry receipts. */ }
    }
    proto.open = function (method, target) {
      const result = open.apply(this, arguments);
      try {
        requests.delete(this);
        const request = match(method, target);
        if (request) {
          requests.set(this, request);
          this.addEventListener("load", onLoad);
        }
      } catch (_) { /* Leave unrelated page requests alone. */ }
      return result;
    };
    proto.send = function (body) {
      try { trackStatus(requests.get(this), body); } catch (_) { /* Unsupported form. */ }
      return send.apply(this, arguments);
    };
  }

  if (typeof window.fetch === "function") {
    const fetch = window.fetch;
    window.fetch = function (input, init) {
      const result = fetch.apply(this, arguments);
      try {
        const request = match((init && init.method) || (input && input.method), input && input.url || input);
        if (request) {
          trackStatus(request, init && init.body);
          result.then(function (response) {
            if (!current() || response.redirected || !response.ok || response.url !== request.url) return;
            return response.clone().json().then(function (reply) { receipt(request, reply); });
          }).catch(function () { /* Transport error, consumed stream or malformed response. */ });
        }
      } catch (_) { /* Always return the page's original fetch promise. */ }
      return result;
    };
  }
})
