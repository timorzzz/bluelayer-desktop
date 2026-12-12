(function () {
  "use strict";
  var id = function (k) {
      return document.getElementById(k);
    },
    F = window.accountFlow;
  var who = "",
    profile = null,
    tab = "home",
    token = 0,
    inflight = null,
    loginBusy = false,
    paused = false,
    web = "",
    dialog = "",
    timer = null,
    transientTimer = null,
    suspended = false;
  var phases = {},
    watchUntil = 0;
  function rpc(path, data) {
    return new Promise(function (resolve, reject) {
      var x = new XMLHttpRequest();
      x.open(data ? "POST" : "GET", path, true);
      x.timeout = 22000;
      x.setRequestHeader("Cache-Control", "no-cache");
      if (data)
        x.setRequestHeader("Content-Type", "application/x-www-form-urlencoded");
      x.onreadystatechange = function () {
        if (x.readyState !== 4) return;
        if (x.status !== 200) {
          reject(new Error("暂时无法读取面板，请检查网络后重试。"));
          return;
        }
        try {
          resolve(F.decode(x.responseText));
        } catch (e) {
          reject(new Error("面板暂未返回有效账户信息，请稍后刷新。"));
        }
      };
      x.onerror = x.ontimeout = function () {
        reject(new Error("连接面板超时，请稍后重试。"));
      };
      var body = data
        ? Object.keys(data)
            .map(function (k) {
              return encodeURIComponent(k) + "=" + encodeURIComponent(data[k]);
            })
            .join("&")
        : null;
      x.send(body);
    });
  }
  function command(action) {
    window.prompt("bluelayer-account-action", action);
  }
  function portal(kind) {
    web = kind;
    if (kind === "recharge") watchUntil = Date.now() + 180000;
    command(kind);
    schedule();
  }
  function clearPortal() {
    if (!web) return;
    web = "";
    command("close");
  }
  function phase(key, value) {
    var k = "bluelayer:guide:v1:" + key;
    if (value !== undefined) {
      phases[k] = value;
      try {
        localStorage.setItem(k, value);
      } catch (e) {}
      return value;
    }
    try {
      return localStorage.getItem(k) || phases[k] || "";
    } catch (e) {
      return phases[k] || "";
    }
  }
  function field(key, value) {
    var fields = document.querySelectorAll('[data-field="' + key + '"]');
    for (var i = 0; i < fields.length; i++) fields[i].textContent = value;
  }
  function page(name) {
    document.body.setAttribute("data-page", name);
    ["login", "wallet", "dashboard", "loading", "routes"].forEach(function (k) {
      if (id(k)) id(k).hidden = k !== name;
    });
    id("nav").hidden = !profile || window.netUI.tv;
    var nav = id("nav").querySelectorAll("button");
    for (var i = 0; i < nav.length; i++)
      nav[i].classList.toggle(
        "chosen",
        nav[i].getAttribute("data-action") === tab
      );
  }
  function message(txt) {
    id("notice").textContent = txt;
    id("notice").hidden = !txt;
    clearTimeout(transientTimer);
    if (txt)
      transientTimer = setTimeout(function () {
        id("notice").hidden = true;
      }, 4200);
  }
  var dialogTrigger = null;
  function closeDialog() {
    dialog = "";
    id("overlay").hidden = true;
    if (dialogTrigger && dialogTrigger.offsetWidth) dialogTrigger.focus();
    dialogTrigger = null;
  }
  function showDialog(kind, title, text, action) {
    if (!dialog) dialogTrigger = document.activeElement;
    dialog = kind;
    id("dialogTitle").textContent = title;
    id("dialogCopy").textContent = text;
    id("confirm").textContent = action;
    id("overlay").hidden = false;
    id("later").textContent = kind === "network" ? "关闭" : kind === "logout" ? "取消" : "稍后再说";
    if (document.body.classList.contains("television")) id(kind === "logout" ? "later" : "confirm").focus();
  }
  function schedule() {
    clearTimeout(timer);
    if (
      paused ||
      suspended ||
      (!profile && web !== "register" && id("loading").hidden)
    )
      return;
    if (!web && profile && phase(who) !== "waiting") return;
    var waiting =
      profile && phase(who) === "waiting" && Date.now() < watchUntil;
    timer = setTimeout(
      function () {
        refresh(false);
      },
      web === "register" || web === "recharge" || web === "shop" || waiting
        ? 5500
        : 60000
    );
  }
  function formatBytes(n) {
    if (!isFinite(n) || n < 0) return "—";
    var u = ["B", "KB", "MB", "GB", "TB"],
      i = 0;
    while (n >= 1024 && i < 4) {
      n /= 1024;
      i++;
    }
    return n.toFixed(i ? 2 : 0) + " " + u[i];
  }
  function apply(data) {
    if (!data || !(data.true_name || data.username))
      throw new Error("账户信息不完整，请稍后刷新。");
    var key = String(data.true_name || data.username).toLowerCase();
    if (who && who !== key) {
      closeDialog();
      tab = "home";
      watchUntil = 0;
      clearPortal();
    }
    var previousActive = who === key && profile ? profile.active : null;
    who = key;
    var amount = F.cents(data.balance),
      active = F.entitled(data, Date.now());
    profile = { active: active, balance: amount };
    window.netUI.sync(key, active, data.pc_sub, data.android_sub, F.expiryMillis(data.class_expire));
    var t = data.traffic || {},
      left =
        t.total != null && t.used != null
          ? Math.max(0, Number(t.total) - Number(t.used))
          : NaN;
    field("remaining", formatBytes(left));
    field(
      "expiry",
      active === false && Number(data["class"]) === 0
        ? "未开通"
        : data.class_expire || "—"
    );
    field(
      "level",
      active === true
        ? "VIP " + data["class"]
        : active === false
          ? "暂无有效套餐"
          : "套餐状态待确认"
    );
    field("balance", amount === null ? "—" : "¥ " + (amount / 100).toFixed(2));
    field("account", data.true_name || data.username);
    field(
      "line",
      active === false
        ? "需购买套餐"
        : active === true
          ? "正在读取线路"
          : "等待套餐状态"
    );
    page(
      tab === "wallet" ? "wallet" : tab === "routes" ? "routes" : "dashboard"
    );
    id("password").value = "";
    id("loginMessage").textContent = "";
    if (web === "register") clearPortal();
    window.netUI.paint();
    if (window.netUI.tv) return;
    var result = F.advance(phase(key), amount, active);
    phase(key, result.phase);
    if (active === true) {
      if (dialog === "buy" || dialog === "recharge") closeDialog();
      if (web === "shop" && previousActive === false) {
        clearPortal();
        message("套餐已开通，账户信息已更新。");
      }
    } else if (result.ask === "buy") {
      if (web === "recharge") clearPortal();
      showDialog(
        "buy",
        "余额已到账",
        "当前余额为 ¥ " +
          (amount / 100).toFixed(2) +
          "，还没有有效套餐。现在去选择套餐吗？",
        "去购买套餐"
      );
    } else if (result.ask === "recharge") {
      if (web !== "recharge")
        showDialog(
          "recharge",
          "请先充值余额",
          "你的余额为 0 元，当前没有有效套餐。充值到账后会提醒你选择套餐。",
          "去充值"
        );
    }
  }
  function lost(text) {
    var wasLoggedIn = !!profile;
    if (wasLoggedIn || !web) window.netUI.clear();
    watchUntil = 0;
    profile = null;
    who = "";
    tab = "home";
    closeDialog();
    page("login");
    id("loginMessage").textContent = text || "";
    if (wasLoggedIn && web) clearPortal();
  }
  function refresh(manual) {
    if (paused || loginBusy || suspended) return;
    if (inflight) return inflight;
    var gen = token,
      h = rpc("/v1/userinfo");
    inflight = h;
    return h
      .then(function (reply) {
        if (token !== gen || paused) return;
        if (reply.code === 200) {
          apply(reply.data);
          if (manual && !dialog) message("账户信息已更新");
        } else if (reply.code === 401 || reply.code === 403)
          lost(
            reply.code === 403
              ? "该账户目前不可用"
              : profile
                ? "登录已过期，请重新登录"
                : ""
          );
        else throw new Error("暂时无法确认账户状态，请稍后刷新。");
      })
      .catch(function (e) {
        if (token !== gen || paused) return;
        if (!profile && web !== "register") {
          page("login");
          id("loginMessage").textContent = e.message;
        }
        if (manual) message(e.message);
      })
      .then(function () {
        if (inflight === h) inflight = null;
        schedule();
      });
  }
  function submit(e) {
    e.preventDefault();
    if (loginBusy) return;
    loginBusy = true;
    token++;
    inflight = null;
    clearTimeout(timer);
    id("submit").disabled = true;
    id("loginMessage").textContent = "正在登录…";
    rpc("/v1/login", {
      username: id("email").value.trim(),
      password: id("password").value
    })
      .then(function (r) {
        if (r.code !== 200)
          throw new Error(r.info || "登录失败，请检查邮箱和密码。");
        apply(r.data);
      })
      .catch(function (e) {
        id("loginMessage").textContent = e.message;
      })
      .then(function () {
        loginBusy = false;
        id("submit").disabled = false;
        schedule();
      });
  }
  function signout() {
    if (suspended) return;
    suspended = true;
    token++;
    inflight = null;
    clearTimeout(timer);
    rpc("/v1/logout")
      .then(function (reply) {
        if (reply.code !== 200 && reply.code !== 401)
          throw new Error("退出未完成，请重试。");
        lost("");
        web = "";
        message("已退出登录");
      })
      .catch(function (e) {
        message(e.message);
      })
      .then(function () {
        suspended = false;
        schedule();
      });
  }
  function action(k) {
    if (profile && window.netUI.action(k, profile.active)) return;
    if (k === "dismiss") {
      closeDialog();
      return;
    }
    if (k === "refresh") {
      refresh(true);
      return;
    }
    if (k === "home" || k === "wallet" || k === "routes") {
      if (!profile) return;
      tab = k;
      page(k === "home" ? "dashboard" : k);
      refresh(false);
      return;
    }
    if (k === "logout") {
      showDialog("logout", "退出登录", "退出当前账号？", "退出登录");
      return;
    }
    if (
      k === "register" ||
      k === "reset" ||
      k === "notice" ||
      k === "support" ||
      k === "invite" ||
      k === "shop" ||
      k === "recharge"
    ) {
      closeDialog();
      portal(k);
      return;
    }
    if (k === "eye") {
      var pw = id("password");
      pw.type = pw.type === "password" ? "text" : "password";
      return;
    }
    if (k === "connect" || k === "network") {
      if (!profile) return;
      if (profile.active === false) {
        if (profile.balance === 0)
          showDialog(
            "recharge",
            "请先充值余额",
            "当前没有有效套餐，先充值再选择套餐。",
            "去充值"
          );
        else
          showDialog(
            "buy",
            "选择套餐",
            "当前没有有效套餐，请先选择需要的套餐。",
            "去购买套餐"
          );
      } else if (profile.active === null) refresh(true);
      else window.netUI.connect();
    }
  }
  id("credentials").addEventListener("submit", submit);
  document.addEventListener("click", function (e) {
    var el = e.target;
    while (el && el.getAttribute) {
      var k = el.getAttribute("data-action");
      if (k) {
        e.preventDefault();
        action(k);
        return;
      }
      el = el.parentNode;
    }
  });
  id("confirm").onclick = function () {
    var k = dialog;
    closeDialog();
    if (k === "logout") signout();
    else if (k === "recharge" || k === "buy")
      portal(k === "buy" ? "shop" : "recharge");
  };
  window.accountApp = {
    refresh: function () {
      refresh(false);
    },
    returned: function () {
      if (web === "recharge") watchUntil = Date.now() + 180000;
      web = "";
      refresh(false);
      schedule();
    },
    pause: function () {
      paused = true;
      clearTimeout(timer);
    },
    resume: function () {
      paused = false;
      refresh(false);
      schedule();
    },
    back: function () {
      if (window.netUI.back()) return true;
      if (dialog) {
        closeDialog();
        return true;
      }
      if (profile && tab !== "home") {
        action("home");
        return true;
      }
      return false;
    }
  };
  window.netUI.onAccountAction = action;
  refresh(false);
})();
