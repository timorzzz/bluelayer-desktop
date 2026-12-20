import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";

const observer = readFileSync(new URL("../../src-tauri/src/cmd/checkout-observer.js", import.meta.url), "utf8");
const origin = "https://panel.test";
const buy = "/user/buy";
const code = "/user/code";
const create = "/user/payment/purchase";
const status = "/payment/status";
const cash = { ret: 1, msg: "充值成功，充值的金额为39.9元。" };
const order = { ret: 0, pid: "00ab23CD", qrcode: "mock" };
const paid = { ret: 1, result: true };

function fixture(kind, page, initial = page, framed = false) {
  const events = [];
  const location = new URL(page, origin);
  const document = { get baseURI() { return location.href; } };
  class XHR extends EventTarget {
    open(method, url) {
      this.method = method;
      this.url = new URL(url, location).href;
    }
    send(body) { this.body = body; }
    finish(reply, { status = 200, url = this.url, json = false } = {}) {
      this.status = status;
      this.responseURL = new URL(url, location).href;
      this.responseType = json ? "json" : "";
      if (json) this.response = reply;
      else this.responseText = typeof reply === "string" ? reply : JSON.stringify(reply);
      this.dispatchEvent(new Event("load"));
    }
  }
  let pending;
  const window = { XMLHttpRequest: XHR, Request, fetch(input, init) {
    assert.ok(!pending, "observer issued an extra request");
    pending = { input, init, ...Promise.withResolvers() };
    return pending.promise;
  } };
  window.top = framed ? {} : window;
  const install = runInNewContext(observer, { window, location, document, URL, URLSearchParams });
  for (let i = 0; i < 2; i++) install(kind, origin, initial, (event) => events.push(event));

  function xhr(url, reply, options = {}) {
    const x = options.reuse || new XHR();
    x.open(options.method || "POST", url);
    x.send(options.body);
    assert.equal(x.body, options.body);
    if (reply !== undefined) x.finish(reply, options);
    return x;
  }

  async function fetchReply(input, reply, options = {}) {
    const init = options.init || { method: "POST", body: options.body };
    const result = window.fetch(input, init);
    assert.equal(result, pending.promise);
    assert.equal(input, pending.input);
    assert.equal(init, pending.init);
    if (options.navigate) location.href = new URL(options.navigate, origin).href;
    if (options.fail) {
      pending.reject(new Error("offline"));
      await assert.rejects(result, /offline/);
    } else {
      const text = typeof reply === "string" ? reply : JSON.stringify(reply);
      const response = new Response(text, { status: options.status || 200 });
      Object.defineProperties(response, {
        url: { value: new URL(options.url || input.url || input, location).href },
        redirected: { value: !!options.redirected },
      });
      pending.resolve(response);
      assert.equal(await result, response);
      assert.equal(response.bodyUsed, false);
      assert.equal(await response.text(), text);
    }
    pending = null;
    await setImmediate();
  }
  return { events, location, xhr, fetchReply };
}

test("observer requires the original secure top-level checkout document", async () => {
  for (const args of [
    ["purchase", "/user/shop", "/user/shop", true],
    ["purchase", "https://other.test/user/shop", "/user/shop"],
    ["purchase", "http://panel.test/user/shop", "/user/shop"],
    ["purchase", "/auth/login", "/user/shop"],
    ["purchase", "/user/shop/other", "/user/shop"],
    ["support", "/user/shop"],
  ]) {
    const f = fixture(...args);
    f.xhr(buy, { ret: 1 });
    await f.fetchReply(buy, { ret: 1 });
    assert.deepEqual(f.events, []);
  }
});

test("same-origin POST /user/buy works on shop aliases and configured paths with one notification", async () => {
  for (const page of ["/user/shop", "/user/clientshop", "/user/custom"]) {
    const f = fixture("purchase", page, page === "/user/custom" ? page : "/user/shop");
    f.xhr("buy", { ret: "1" }, { json: true });
    await f.fetchReply(new Request(origin + buy, { method: "POST" }), { ret: 1 }, { init: {} });
    assert.deepEqual(f.events, ["purchase", "purchase"]);
  }
});

test("coupon, GET, transport failures, HTML, cross-origin and redirected replies are not purchases", async () => {
  const f = fixture("purchase", "/user/shop");
  for (const [url, reply, options] of [
    ["/user/coupon_check", { ret: 1 }],
    [buy + "/extra", { ret: 1 }],
    [code, cash],
    [buy, { ret: -1 }],
    [buy, { ret: true }],
    [buy, "<html>购买成功</html>"],
    [buy, "{invalid"],
    [buy, { ret: 1 }, { method: "GET", init: { method: "GET" } }],
    [buy, { ret: 1 }, { status: 500 }],
    ["https://other.test/user/buy", { ret: 1 }],
    [buy, { ret: 1 }, { url: "https://other.test/user/buy" }],
    [buy, { ret: 1 }, { url: "/auth/login" }],
    [buy, { ret: 1 }, { url: buy + "?other" }],
  ]) {
    f.xhr(url, reply, options);
    await f.fetchReply(url, reply, options);
  }
  await f.fetchReply(buy, { ret: 1 }, { redirected: true });
  await f.fetchReply(buy, null, { fail: true });
  assert.deepEqual(f.events, []);
});

test("cash redemption excludes traffic vouchers and unrelated shop replies", async () => {
  const f = fixture("recharge", "/user/clientcode", code);
  f.xhr(code, { ret: 1, msg: "流量兑换成功" });
  f.xhr(code, { ...cash, ret: 0 });
  f.xhr(buy, { ret: 1 });
  await f.fetchReply(code, { ret: 1, msg: "充值成功" });
  assert.deepEqual(f.events, []);
  const x = f.xhr(code, cash);
  assert.deepEqual(JSON.parse(x.responseText), cash);
  await f.fetchReply(code, { ret: "1", msg: "充值成功，充值的金额为10元。" });
  assert.deepEqual(f.events, ["cash", "cash"]);
});

test("QR and URL create orders only; paid requires an exact tracked pid and explicit status", async () => {
  const f = fixture("recharge", code);
  const body = "pid=" + order.pid;
  f.xhr(status, paid, { body });
  f.xhr(create, { ...order, pid: "invalid" });
  f.xhr(create, { ...order, ret: 1 });
  await f.fetchReply(create, { ...order, qrcode: " " });
  assert.deepEqual(f.events, []);
  f.xhr(create, order);
  f.xhr(status, { ret: 1, result: false }, { body });
  f.xhr(status, { ret: 1, result: "true" }, { body });
  f.xhr(status, { ret: 0, result: true }, { body });
  f.xhr(status, paid, { body: "pid=89abcdef" });
  await f.fetchReply(status, paid, { body: body + "&pid=00000001" });
  assert.deepEqual(f.events, ["order:" + order.pid]);

  const stale = f.xhr(status, undefined, { body });
  const next = { ret: "1", pid: "AA123456", url: "https://cashier.test" };
  await f.fetchReply(create, next);
  stale.finish(paid);
  f.xhr(status, paid, { body });
  assert.deepEqual(f.events, ["order:" + order.pid, "order:" + next.pid]);
  await f.fetchReply(status, paid, { body: new URLSearchParams({ pid: next.pid }) });
  f.xhr(status, paid, { body: "pid=" + next.pid });
  assert.deepEqual(f.events, ["order:" + order.pid, "order:" + next.pid, "paid:" + next.pid]);
});

test("a reused XHR cannot report an aborted call, and callbacks from the previous page are ignored", async () => {
  const f = fixture("purchase", "/user/shop");
  const x = f.xhr(buy);
  f.xhr(buy, { ret: 1 }, { method: "GET", reuse: x });
  f.xhr(buy, { ret: 1 }, { reuse: x });
  f.xhr(buy, undefined, { reuse: x });
  await f.fetchReply(buy, { ret: 1 }, { navigate: "/user/clientshop" });
  x.finish({ ret: 1 });
  f.xhr(buy, { ret: 1 });
  assert.deepEqual(f.events, ["purchase"]);
});
