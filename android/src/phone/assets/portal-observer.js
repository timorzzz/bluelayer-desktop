// Runs only in the top-level SSPanel registration, wallet or shop document.
(function (kind, expectedOrigin, expectedPath, bridge) {
  "use strict";
  if (window !== window.top || location.origin !== expectedOrigin ||
      location.pathname !== expectedPath || window.__bluelayerReceiptObserver) return;
  window.__bluelayerReceiptObserver = true;
  var open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, target) {
    var result = open.apply(this, arguments);
    if (String(method).toUpperCase() !== "POST") return result;
    var url = new URL(target, document.baseURI);
    if (url.origin !== expectedOrigin) return result;
    var path = url.pathname;
    if (!(kind === "register" && path === "/auth/register" ||
          kind === "shop" && path === "/user/buy" ||
          kind === "recharge" && (path === "/user/payment/purchase" || path === "/user/code"))) return result;
    var xhr = this;
    xhr.addEventListener("load", function receipt() {
      xhr.removeEventListener("load", receipt);
      try {
        var finalUrl = new URL(xhr.responseURL);
        if (xhr.status < 200 || xhr.status >= 300 || finalUrl.origin !== expectedOrigin ||
            finalUrl.pathname !== path || location.pathname !== expectedPath) return;
        var reply = xhr.responseType === "json" ? xhr.response : JSON.parse(xhr.responseText);
        if (!reply) return;
        var success = reply.ret === 1 || reply.ret === "1";
        if (path === "/user/payment/purchase") {
          var qr = (reply.ret === 0 || reply.ret === "0") && typeof reply.qrcode === "string" && reply.qrcode;
          var redirect = success && typeof reply.url === "string" && reply.url;
          if ((qr || redirect) && typeof reply.pid === "string" && /^[a-f0-9]{8}$/i.test(reply.pid))
            window.prompt(bridge, "order:" + reply.pid);
        } else if (success) {
          // Only cash redemption in this panel returns ret=1; also verify the cash receipt.
          if (path === "/user/code" && !/^充值成功，充值的金额为\d+(?:\.\d+)?元。$/.test(reply.msg)) return;
          window.prompt(bridge, kind);
        }
      } catch (ignored) { /* Invalid JSON, redirects and transport errors carry no receipt. */ }
    });
    return result;
  };
})
