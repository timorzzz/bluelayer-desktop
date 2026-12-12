(function () {
  "use strict";
  function q(s) {
    return document.querySelector(s);
  }
  function each(s, fn) {
    Array.prototype.forEach.call(document.querySelectorAll(s), fn);
  }
  function text(s, value) {
    each(s, function (e) {
      e.textContent = value;
    });
  }
  function send(cmd, value) {
    window.prompt(
      "bluelayer-network",
      JSON.stringify({ cmd: cmd, value: value || "" })
    );
  }
  var tv = document.body.classList.contains("television"),
    account = "",
    entitlement = null,
    url = "",
    active = false;
  var state = {},
    rates = [],
    sheet = "",
    dialog = null,
    focusBefore = null,
    lastRows = "",
    lastGeo = "",
    lastError = "",
    step = 1;
  function visible(e) {
    return (
      e &&
      e.getBoundingClientRect().width > 0 &&
      e.getBoundingClientRect().height > 0
    );
  }
  function toast(msg) {
    var n = q("#notice");
    n.textContent = msg;
    n.hidden = false;
    clearTimeout(toast.t);
    toast.t = setTimeout(function () {
      n.hidden = true;
    }, 4000);
  }
  function loadingRoutes() {
    return state.stage === "loading" || state.stage === "connecting" ||
      (entitlement === true && url && (!state.stage || state.stage === "idle"));
  }
  function flagBadge(box, label, loading, exactCode) {
    var code = exactCode || (label ? window.routeRegion.code(label) : "");
    var key = loading ? "loading" : code || "world";
    if (box.dataset.flag === key) return;
    box.dataset.flag = key;
    box.textContent = "";
    if (code && !loading) {
      var img = document.createElement("img");
      img.alt = "";
      img.src = "flags/" + code.toLowerCase() + ".png";
      box.appendChild(img);
    } else {
      var icon = document.createElement("i");
      icon.className = loading ? "waitRing" : "worldMark";
      box.appendChild(icon);
    }
  }
  function delayLabel(name) {
    var ms = (state.delays || {})[name];
    return ms == null ? "—" : ms < 0 ? "超时" : ms + " ms";
  }
  function paintTvExit(connected, geo) {
    var panel = q("#tvExit"), canvas = q(".tvExitGlobe");
    panel.hidden = !connected;
    var point = connected && typeof geo.lat === "number" && typeof geo.lon === "number";
    canvas.hidden = !point;
    q(".tvConnection").classList.toggle("hasExitPoint", point);
    if (!connected) return;
    if (point) globe(canvas, geo);
    var name = window.routeRegion.country(geo.code), badge = q("#tvExitFlag");
    badge.hidden = !name;
    if (name) flagBadge(badge, "", false, geo.code);
    var place = [name || geo.country, geo.city].filter(Boolean).join(" · ");
    text("#tvPlace", place || (geo.ip || geo.unavailable ? "归属地待确认" : "正在查询出口"));
    text("#tvIp", geo.ip || (geo.unavailable ? "暂未获取" : "查询中…"));
    var states = { checking:"检测中…", catalog:"地区片库可见", original:"原创片可见",
      blocked:"访问受限", "titles-unavailable":"样片不可用", unknown:"检测未完成" };
    var mode = state.catalogState || "checking", country = window.routeRegion.country(state.catalogRegion);
    text("#tvCatalogState", states[mode] || states.unknown);
    q("#tvCatalogState").dataset.result = mode;
    text("#tvCatalogRegion", country ? " · " + country + " (" + state.catalogRegion + ")" :
      mode === "checking" ? "" : " · 地区待确认");
    q("[data-action=tv-diagnostics]").setAttribute("aria-disabled", String(mode === "checking"));
  }
  function nodeList(parent, names, isGroup) {
    if (!parent) return;
    var focused = document.activeElement, focusName = focused && focused.dataset.key,
      inside = parent.contains(focused), scroll = parent.scrollTop;
    parent.textContent = "";
    var busy = !names.length && loadingRoutes();
    parent.setAttribute("aria-busy", String(!!busy));
    if (!names.length) {
      var empty = document.createElement("div");
      empty.className = "routeStatus";
      var msg = document.createElement("p");
      msg.setAttribute("role", "status");
      msg.textContent = busy ? "正在读取线路…" : entitlement === false ?
        "当前账号没有有效套餐" : state.error || "暂未读取到线路";
      empty.appendChild(msg);
      if (busy) {
        var ghosts = document.createElement("div");
        ghosts.className = "routeSkeleton";
        ghosts.setAttribute("aria-hidden", "true");
        for (var i = 0; i < 3; i++) ghosts.appendChild(document.createElement("i"));
        empty.appendChild(ghosts);
      } else if (entitlement) {
        var retry = document.createElement("button");
        retry.className = "chip"; retry.textContent = "刷新线路";
        retry.onclick = function () { send("retry"); };
        empty.appendChild(retry);
      }
      parent.appendChild(empty);
      return;
    }
    names.forEach(function (n) {
      var b = document.createElement("button");
      b.type = "button";
      b.className = "netRow";
      b.dataset.key = n;
      b.setAttribute(
        "aria-pressed",
        String(n === (isGroup ? state.group : state.selected))
      );
      var name = document.createElement("b");
      if (!isGroup) {
        var badge = document.createElement("span");
        badge.className = "rowFlag";
        badge.setAttribute("aria-hidden", "true");
        flagBadge(badge, n, false);
        b.appendChild(badge);
      }
      name.textContent = isGroup ? n : window.routeRegion.label(n);
      b.appendChild(name);
      var latency = document.createElement("small");
      latency.className = "lineLatency";
      latency.textContent = isGroup ? "" : delayLabel(n);
      b.appendChild(latency);
      var check = document.createElement("span");
      check.className = "rowCheck";
      check.setAttribute("aria-hidden", "true");
      b.appendChild(check);
      b.onclick = function () {
        send(isGroup ? "group" : "node", n);
        if (sheet) dismiss();
      };
      parent.appendChild(b);
      if (inside && focusName === n) b.focus();
    });
    parent.scrollTop = scroll;
  }
  function dismiss() {
    if (!dialog) return false;
    dialog.parentNode.removeChild(dialog);
    dialog = null;
    sheet = "";
    lastRows = "";
    if (focusBefore && visible(focusBefore)) focusBefore.focus();
    return true;
  }
  function show(which) {
    dismiss();
    focusBefore = document.activeElement;
    sheet = which;
    dialog = document.createElement("div");
    dialog.className = "netCover";
    var box = document.createElement("section");
    box.className = "netSheet";
    box.setAttribute("role", "dialog");
    var header = document.createElement("header"),
      title = document.createElement("h2"),
      close = document.createElement("button");
    title.textContent =
      which === "map"
        ? "出口地图"
        : which === "groups"
          ? "线路分组"
          : "选择线路";
    close.className = "sheetClose";
    close.type = "button";
    close.setAttribute("aria-label", "关闭");
    box.setAttribute("aria-label", title.textContent);
    box.setAttribute("aria-modal", "true");
    close.onclick = dismiss;
    header.appendChild(title);
    header.appendChild(close);
    box.appendChild(header);
    if (which === "map") {
      var canvas = document.createElement("canvas");
      box.appendChild(canvas);
      var info = document.createElement("p");
      info.className = "locationText";
      box.appendChild(info);
    } else {
      var list = document.createElement("div");
      list.className = "netItems";
      box.appendChild(list);
    }
    dialog.appendChild(box);
    dialog.onclick = function (e) {
      if (e.target === dialog) dismiss();
    };
    document.body.appendChild(dialog);
    lastRows = "";
    lastGeo = "";
    paint();
    close.focus();
  }
  function flag(code) {
    if (!/^[A-Z]{2}$/.test(code || "")) return "";
    return String.fromCodePoint(
      127397 + code.charCodeAt(0),
      127397 + code.charCodeAt(1)
    );
  }
  function globe(canvas, g) {
    if (!canvas) return;
    canvas.width = canvas.height = 510;
    var c = canvas.getContext("2d");
    var rad = Math.PI / 180,
      lat = (isFinite(g.lat) ? g.lat : 24) * rad,
      lon = (isFinite(g.lon) ? g.lon : 110) * rad;
    var R = 224,
      C = 255;
    c.clearRect(0, 0, 510, 510);
    c.beginPath();
    c.arc(C, C, R, 0, Math.PI * 2);
    c.fillStyle = "#d5e7fc";
    c.fill();
    function xy(x, y) {
      var a = y * rad,
        b = x * rad - lon,
        z =
          Math.sin(lat) * Math.sin(a) +
          Math.cos(lat) * Math.cos(a) * Math.cos(b);
      return [
        C + R * Math.cos(a) * Math.sin(b),
        C -
          R *
            (Math.cos(lat) * Math.sin(a) -
              Math.sin(lat) * Math.cos(a) * Math.cos(b)),
        z
      ];
    }
    c.save();
    c.clip();
    (window.mapLand || []).forEach(function (ring) {
      c.beginPath();
      var visibleCount = 0;
      ring.forEach(function (p, i) {
        var a = xy(p[0], p[1]);
        if (a[2] > 0) visibleCount++;
        else {
          var dx = a[0] - C,
            dy = a[1] - C,
            len = Math.sqrt(dx * dx + dy * dy) || 1;
          a = [C + (R * dx) / len, C + (R * dy) / len];
        }
        if (!i) c.moveTo(a[0], a[1]);
        else c.lineTo(a[0], a[1]);
      });
      if (visibleCount) {
        c.closePath();
        c.fillStyle = "#98b8d9";
        c.fill();
      }
    });
    c.restore();
    if (g.lat != null && g.lon != null) {
      c.beginPath();
      c.arc(C, C, 12, 0, 7);
      c.fillStyle = "#fff";
      c.fill();
      c.beginPath();
      c.arc(C, C, 7, 0, 7);
      c.fillStyle = "#2460da";
      c.fill();
    }
  }
  function stamp(n) {
    return n >= 1000000
      ? (n / 1000000).toFixed(2) + " MB/s"
      : n >= 1000
        ? (n / 1000).toFixed(1) + " KB/s"
        : Math.round(n) + " B/s";
  }
  function chart(u, d) {
    var now = Math.floor(Date.now() / 1000);
    if (!rates.length || rates[rates.length - 1][0] !== now)
      rates.push([now, u, d]);
    else rates[rates.length - 1] = [now, u, d];
    rates = rates.filter(function (v) {
      return v[0] >= now - 60;
    });
    text('[data-rate="up"]', stamp(u));
    text('[data-rate="down"]', stamp(d));
    var max = 1000;
    rates.forEach(function (v) {
      while (max < Math.max(v[1], v[2])) max *= 2;
    });
    text(".scaleTop", stamp(max));
    ["up", "down"].forEach(function (key, idx) {
      var path = "",
        first = 0,
        last = 0,
        prev = 0;
      rates.forEach(function (v, i) {
        var x = 300 + (v[0] - now) * 5,
          y = 66 - (62 * v[idx + 1]) / max;
        if (!i) {
          first = x;
          path = "M" + x + " " + y;
        } else {
          var mid = (last + x) / 2;
          path +=
            " C" + mid + " " + prev + " " + mid + " " + y + " " + x + " " + y;
        }
        last = x;
        prev = y;
      });
      var l = q("." + key + "Line"),
        a = q("." + key + "Area");
      if (l) l.setAttribute("d", path);
      if (a)
        a.setAttribute("d", path + " L" + last + " 66 L" + first + " 66 Z");
    });
  }
  function paint() {
    if (!active) return;
    var connected = state.stage === "connected",
      working = state.stage === "connecting",
      label = connected ? "断开连接" : working ? "正在连接…" : "启动连接";
    each("[data-action=connect]", function (b) {
      if (b.classList.contains("tvPower")) b.textContent = label;
      else if (b.lastElementChild) b.lastElementChild.textContent = label;
      b.dataset.connected = String(connected);
      b.setAttribute("aria-label", label);
      var mark = b.querySelector(".powerMark path");
      if (mark)
        mark.setAttribute(
          "d",
          connected ? "M7 7h10v10H7z" : "M12 2v10 M6 5a8.5 8.5 0 1 0 12 0"
        );
    });
    each(".pill", function (b) {
      b.classList.toggle("on", connected);
      var t = connected ? "已连接" : working ? "连接中" : "未连接";
      if (!b.lastChild || b.lastChild.nodeType !== 3)
        b.appendChild(document.createTextNode(t));
      else b.lastChild.nodeValue = t;
    });
    each("[data-action=mode-rule],[data-action=mode-global]", function (b) {
      b.setAttribute(
        "aria-pressed",
        String(b.dataset.action === "mode-" + (state.mode || "rule"))
      );
    });
    text(
      "[data-action=mode-toggle]",
      state.mode === "global" ? "全局代理" : "智能代理"
    );
    var waiting = !state.selected && loadingRoutes();
    text(".routeDetails b,.transport strong,#tvNode", state.selected ?
      window.routeRegion.label(state.selected) : waiting ? "正在读取线路…" : "未选择线路");
    each(".stationBadge", function (badge) { flagBadge(badge, state.selected, waiting); });
    text(".routeDetails small", waiting ? "正在获取可用线路" : entitlement === false ?
      "需购买套餐" : state.selected ? (state.delays && state.delays[state.selected] > 0 ?
      state.delays[state.selected] + " ms" : "选择线路") : "等待线路");
    var status = q("#tvLinkStatus");
    if (status) {
      var detail = working ? "正在验证所选线路…" : state.error || "";
      if (status.textContent !== detail) status.textContent = detail;
      status.hidden = !detail;
    }
    var gname =
      state.group === "GLOBAL" ? "全局选择" : state.group || "🔰国外流量";
    text("[data-action=groups],#tvGroup", gname);
    text(".allRoutesHead b", String((state.nodes || []).length));
    text(".pingLink", state.checking ? "测速中…" : "测速");
    if (tv) {
      var ping = q("#tvPing");
      ping.textContent = state.checking ? "测速 " + (state.latencyDone || 0) + "/" + (state.latencyTotal || 0) : "测速";
      ping.setAttribute("aria-disabled", String(!!state.checking || !(state.nodes || []).length));
      var lineDelay = delayLabel(state.selected);
      text("#tvNodeDelay", state.selected && lineDelay !== "—" ? lineDelay : "");
    }
    var rk = JSON.stringify([
      state.nodes,
      state.groups,
      state.selected,
      state.group,
      tv ? null : state.delays,
      sheet,
      entitlement,
      state.stage, state.error
    ]);
    if (rk !== lastRows) {
      nodeList(q(".allRouteRows"), state.nodes || [], false);
      if (dialog && sheet !== "map")
        nodeList(
          dialog.querySelector(".netItems"),
          sheet === "groups" ? state.groups || [] : state.nodes || [],
          sheet === "groups"
        );
      lastRows = rk;
    }
    if (tv) each(".allRouteRows .netRow", function (row) {
      var label = row.querySelector(".lineLatency"), next = delayLabel(row.dataset.key);
      if (label && label.textContent !== next) label.textContent = next;
    });
    var geo = state.geo || {},
      loc = [geo.country, geo.city].filter(Boolean).join(" · ");
    text(".mapDetails>b", connected ? loc || "出口已连接" : "尚未连接");
    text(
      ".ipText",
      connected
        ? geo.ip
          ? "出口 IP　" + geo.ip
          : geo.unavailable
            ? "出口查询未完成 · 点击重试"
            : "正在查询出口 IP"
        : "连接后显示出口 IP"
    );
    var geoKey = JSON.stringify([geo, connected, sheet, state.catalogState, state.catalogRegion]);
    if (geoKey !== lastGeo) {
      if (tv) paintTvExit(connected, geo);
      var globeBox = q(".exitGlobe");
      if (globeBox) {
        globeBox.classList.toggle("live", connected && geo.lat != null);
        if (connected && geo.lat != null)
          globe(globeBox.querySelector("canvas"), geo);
      }
      if (dialog && sheet === "map") {
        globe(dialog.querySelector("canvas"), geo);
        dialog.querySelector("p").textContent = connected
          ? [
              state.selected,
              flag(geo.code) + " " + loc,
              geo.ip || "出口信息待确认"
            ]
              .filter(Boolean)
              .join(" → ")
          : "连接后显示实际出口位置";
      }
      lastGeo = geoKey;
    }
    if (state.error && state.error !== lastError) toast(state.error);
    lastError = state.error || "";
  }
  function tick() {
    if (!active || document.hidden) return;
    try {
      var r = JSON.parse(window.prompt("bluelayer-status", ""));
      state = r.state || {};
      paint();
      if (!tv)
        chart(
          state.stage === "connected" ? r.up : 0,
          state.stage === "connected" ? r.down : 0
        );
    } catch (e) {}
  }
  function stepTo(n) {
    step = n;
    q("#emailStep").hidden = n !== 1;
    q("#passwordStep").hidden = n !== 2;
    q("#tvNext").hidden = n !== 1;
    q("#submit").hidden = n !== 2;
    q("#tvPrevious").hidden = n !== 2;
    q("#tvStepTitle").textContent = n === 1 ? "输入邮箱" : "输入密码";
    q("#password").required = n === 2;
    (n === 1 ? q("#email") : q("#password")).focus();
  }
  if (tv) {
    document.addEventListener("click", function (e) {
      var a = e.target.dataset.action;
      if (a === "tv-next") {
        if (q("#email").validity.valid) stepTo(2);
        else toast("请输入有效邮箱");
      }
      if (a === "tv-prev") stepTo(1);
    });
    q("#credentials").addEventListener(
      "submit",
      function (e) {
        if (step === 1) {
          e.preventDefault();
          e.stopImmediatePropagation();
          stepTo(2);
        }
      },
      true
    );
    document.addEventListener("keydown", function (e) {
      if (
        [13, 37, 38, 39, 40].indexOf(e.keyCode) >= 0 &&
        remote(e.keyCode) !== "edit"
      )
        e.preventDefault();
    });
  }
  function remote(code) {
    var root = !q("#overlay").hidden
      ? q("#overlay")
      : q("#login").hidden
        ? q("#dashboard")
        : q("#login");
    var els = Array.prototype.filter.call(
      root.querySelectorAll("button,input"),
      function (el) {
        return visible(el) && !el.disabled;
      }
    );
    if (!els.length) return "";
    var current = document.activeElement;
    if (els.indexOf(current) < 0) {
      els[0].focus();
      return "";
    }
    if (code === 13) {
      if (current.tagName === "INPUT") {
        current.focus();
        return "edit";
      }
      current.click();
      return "";
    }
    var row = current.classList.contains("netRow"),
      next =
        row &&
        (code === 38
          ? current.previousElementSibling
          : code === 40
            ? current.nextElementSibling
            : null);
    if (next) {
      next.focus();
      return "";
    }
    var dirs = { 37: [-1, 0], 38: [0, -1], 39: [1, 0], 40: [0, 1] },
      d = dirs[code];
    if (!d) return "";
    var r = current.getBoundingClientRect(),
      best = null,
      cost = Infinity;
    els.forEach(function (el) {
      if (el === current) return;
      var t = el.getBoundingClientRect(),
        dx = (t.left + t.right - r.left - r.right) / 2,
        dy = (t.top + t.bottom - r.top - r.bottom) / 2;
      var forward = dx * d[0] + dy * d[1],
        across = Math.abs(dx * d[1] - dy * d[0]);
      if (forward <= 2) return;
      var score = forward + across * 3 + (across * across) / forward;
      if (score < cost) {
        cost = score;
        best = el;
      }
    });
    if (best) best.focus();
    return "";
  }
  window.netUI = {
    tv: tv,
    remote: remote,
    sync: function (key, valid, sub, alt, expiry) {
      active = true;
      entitlement = valid;
      var former = account;
      account = key;
      if (valid === null) {
        if (former !== key) send("clear");
        return;
      }
      var selected =
        sub ||
        (alt || []).filter(function (x) {
          return /clash|mihomo/i.test(x);
        })[0] ||
        "";
      window.prompt(
        "bluelayer-network",
        JSON.stringify({
          cmd: "sync",
          account: key,
          url: valid ? selected : "",
          expiresAt: valid && isFinite(expiry) ? expiry : 0
        })
      );
      url = selected;
      tick();
    },
    clear: function () {
      active = false;
      account = "";
      url = "";
      entitlement = null;
      state = {};
      rates = [];
      lastRows = "";
      lastGeo = "";
      lastError = "";
      dismiss();
      send("clear");
      if (tv) stepTo(1);
    },
    paint: paint,
    connect: function () {
      send("connect");
    },
    back: function () {
      if (dismiss()) return true;
      if (tv && !q("#login").hidden && step === 2) {
        stepTo(1);
        return true;
      }
      return false;
    },
    action: function (k, valid) {
      if (tv && k === "tv-diagnostics") {
        if (state.stage === "connected" && state.catalogState !== "checking") send("geo");
        return true;
      }
      if (k === "exit-map") {
        show("map");
        if (state.stage === "connected" && !(state.geo || {}).ip) send("geo");
        return true;
      }
      if (k === "choose") {
        show("nodes");
        return true;
      }
      if (k === "groups") {
        if (state.mode !== "global") show("groups");
        return true;
      }
      if (
        ["connect", "mode-rule", "mode-global", "mode-toggle", "ping"].indexOf(
          k
        ) < 0
      )
        return false;
      if (valid !== true) {
        if (tv) {
          toast("当前账号没有可用套餐");
          return true;
        }
        return k !== "connect";
      }
      if (k === "connect") {
        send("connect");
        return true;
      }
      if (k === "ping") {
        if (!tv || !state.checking && (state.nodes || []).length) send("ping");
        return true;
      }
      send(
        "mode",
        k === "mode-toggle"
          ? state.mode === "global"
            ? "rule"
            : "global"
          : k === "mode-global"
            ? "global"
            : "rule"
      );
      return true;
    }
  };
  setInterval(tick, 1000);
})();
