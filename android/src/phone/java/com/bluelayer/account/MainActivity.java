package com.bluelayer.account;

import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.view.View;
import android.webkit.*;
import android.widget.*;
import java.io.*;
import java.util.concurrent.*;

public final class MainActivity extends Activity {
  private static final String PATH = "/__bluelayer_account__/";
  private String origin = "", overlay = "", portalTicket = "", observerScript;
  private FrameLayout root;
  private LinearLayout portal, launch;
  private WebView home, web;
  private final ExecutorService worker = Executors.newSingleThreadExecutor();
  private SharedPreferences pref;
  private boolean askingVpn;

  private boolean television() {
    return getPackageName().endsWith(".tv");
  }

  private Engine engine() {
    return Engine.get(this);
  }

  private void connectVpn() {
    if (askingVpn) return;
    String phase = engine().stage;
    if ("connected".equals(phase) || "connecting".equals(phase)) {
      engine().disconnect();
      return;
    }
    if (!"ready".equals(phase)) {
      if ("error".equals(phase)) engine().retry();
      else toast("正在准备线路");
      return;
    }
    try {
      Intent grant = android.net.VpnService.prepare(this);
      if (grant != null) {
        askingVpn = true;
        startActivityForResult(grant, 740);
      } else startTunnel();
    } catch (Exception e) {
      toast("无法申请 VPN 权限");
    }
  }

  private void startTunnel() {
    Intent i = new Intent(this, TunnelService.class).setAction("start");
    if (android.os.Build.VERSION.SDK_INT >= 26) startForegroundService(i);
    else startService(i);
    if (android.os.Build.VERSION.SDK_INT >= 33
        && checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)
            != android.content.pm.PackageManager.PERMISSION_GRANTED
        && !pref.getBoolean("askedVpnNotifications", false)) {
      pref.edit().putBoolean("askedVpnNotifications", true).apply();
      requestPermissions(new String[] {android.Manifest.permission.POST_NOTIFICATIONS}, 741);
    }
  }

  @Override
  protected void onActivityResult(int req, int result, Intent data) {
    super.onActivityResult(req, result, data);
    if (req == 740) {
      askingVpn = false;
      if (result == RESULT_OK) startTunnel();
      else toast("已取消 VPN 授权");
    }
  }

  private void toast(String msg) {
    Toast.makeText(this, msg, Toast.LENGTH_SHORT).show();
  }

  private void coreCommand(org.json.JSONObject data) {
    String cmd = data.optString("cmd"), val = data.optString("value");
    if ("sync".equals(cmd)) engine().sync(origin, data);
    else if ("clear".equals(cmd)) engine().clear();
    else if ("connect".equals(cmd)) connectVpn();
    else if ("retry".equals(cmd)) engine().retry();
    else if ("ping".equals(cmd)) engine().latency();
    else if ("geo".equals(cmd)) engine().worker.execute(() -> engine().locate());
    else if ("mode".equals(cmd) || "group".equals(cmd) || "node".equals(cmd))
      engine().configure(cmd, val);
  }

  private int dp(int n) {
    return Math.round(n * getResources().getDisplayMetrics().density);
  }

  @Override
  public void onCreate(Bundle saved) {
    super.onCreate(saved);
    pref = getSharedPreferences("panel", MODE_PRIVATE);
    root = new FrameLayout(this);
    setContentView(root);
    getWindow().setStatusBarColor(Color.rgb(244, 247, 251));
    getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR);
    CookieManager.getInstance().setAcceptCookie(true);
    connectPanel();
  }

  private void connectPanel() {
    root.removeAllViews();
    launch = new LinearLayout(this);
    launch.setOrientation(LinearLayout.VERTICAL);
    launch.setGravity(android.view.Gravity.CENTER);
    launch.setBackgroundColor(Color.rgb(244, 247, 252));
    root.addView(launch, -1, -1);
    ImageView mark = new ImageView(this);
    mark.setImageResource(getApplicationInfo().icon);
    int markSize = dp(television() ? 82 : 74);
    launch.addView(mark, markSize, markSize);
    TextView wordmark = new TextView(this);
    wordmark.setText("Bluelayer");
    wordmark.setTextColor(Color.rgb(23, 46, 80));
    wordmark.setTextSize(30);
    wordmark.setTypeface(android.graphics.Typeface.DEFAULT, android.graphics.Typeface.BOLD);
    wordmark.setPadding(0, dp(10), 0, dp(5));
    wordmark.setGravity(android.view.Gravity.CENTER);
    launch.addView(wordmark);
    TextView status = new TextView(this);
    status.setText("正在连接服务");
    status.setTextSize(14);
    status.setTextColor(Color.rgb(82, 104, 133));
    status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
    status.setGravity(android.view.Gravity.CENTER);
    launch.addView(status);
    ProgressBar progress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
    progress.setIndeterminate(true);
    progress.setIndeterminateTintList(android.content.res.ColorStateList.valueOf(Color.rgb(48, 91, 216)));
    LinearLayout.LayoutParams rail = new LinearLayout.LayoutParams(dp(108), dp(5));
    rail.topMargin = dp(18);
    launch.addView(progress, rail);
    Button retry = new Button(this);
    retry.setText("重新连接");
    retry.setAllCaps(false);
    retry.setTextColor(Color.WHITE);
    retry.setBackgroundTintList(android.content.res.ColorStateList.valueOf(Color.rgb(43, 88, 212)));
    retry.setVisibility(View.GONE);
    retry.setOnClickListener(v -> connectPanel());
    LinearLayout.LayoutParams retryBox = new LinearLayout.LayoutParams(dp(134), dp(48));
    retryBox.topMargin = dp(12);
    launch.addView(retry, retryBox);
    worker.submit(
        () -> {
          try {
            String selected = Panel.select(pref);
            runOnUiThread(
                () -> {
                  if (isFinishing() || isDestroyed()) return;
                  origin = selected;
                  openHome();
                });
          } catch (Exception e) {
            runOnUiThread(
                () -> {
                  if (isDestroyed()) return;
                  status.setText("服务暂时无法连接");
                  progress.setVisibility(View.GONE);
                  retry.setVisibility(View.VISIBLE);
                  if (television()) retry.requestFocus();
                });
          }
        });
  }

  private WebView makeWeb() {
    WebView v = new WebView(this);
    // WebView 74 on Android 10 can abort in the GPU glyph renderer on route labels.
    if (android.os.Build.VERSION.SDK_INT == 29) {
      android.content.pm.PackageInfo renderer = WebView.getCurrentWebViewPackage();
      if (renderer != null && renderer.versionName != null && renderer.versionName.startsWith("74.")) {
        v.setLayerType(android.view.View.LAYER_TYPE_SOFTWARE, null);
      }
    }
    WebSettings s = v.getSettings();
    s.setJavaScriptEnabled(true);
    s.setDomStorageEnabled(true);
    s.setAllowFileAccess(false);
    s.setAllowContentAccess(false);
    s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
    CookieManager.getInstance().setAcceptThirdPartyCookies(v, false);
    return v;
  }

  private boolean same(String url) {
    return !origin.isEmpty() && origin.equals(Panel.origin(url));
  }

  private boolean homeDocument() {
    return home != null && (origin + PATH + "index.html").equals(home.getUrl());
  }

  private void signal(String function) {
    if (homeDocument())
      home.evaluateJavascript("window.accountApp && window.accountApp." + function, null);
  }

  private void openHome() {
    home = makeWeb();
    home.setBackgroundColor(Color.rgb(244, 247, 252));
    root.addView(home, 0);
    home.setWebViewClient(
        new WebViewClient() {
          @Override
          public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest req) {
            Uri u = req.getUrl();
            String path = u.getPath();
            if (!same(u.toString()) || path == null || !path.startsWith(PATH)) return null;
            String f = path.substring(PATH.length());
            String mime;
            if ("index.html".equals(f)) mime = "text/html";
            else if ("app.js".equals(f)
                || "portal-payments.js".equals(f)
                || "flow.js".equals(f)
                || "regions.js".equals(f)
                || "network.js".equals(f)
                || "land.js".equals(f)) mime = "application/javascript";
            else if ("style.css".equals(f)) mime = "text/css";
            else if ("logo.png".equals(f) || f.matches("flags/[a-z]{2}\\.png")) mime = "image/png";
            else if ("globe.webp".equals(f) || "seal.webp".equals(f)) mime = "image/webp";
            else
              return new WebResourceResponse(
                  "text/plain", "UTF-8", new ByteArrayInputStream(new byte[0]));
            try {
              return new WebResourceResponse(
                  mime,
                  mime.startsWith("image") ? null : "UTF-8",
                  getAssets().open("index.html".equals(f) && television() ? "tv.html" : f));
            } catch (IOException e) {
              return new WebResourceResponse(
                  "text/plain", "UTF-8", new ByteArrayInputStream(new byte[0]));
            }
          }

          @Override
          public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
            return true;
          }

          @Override
          public void onPageFinished(WebView v, String url) {
            if (v == home && homeDocument() && launch != null) {
              root.removeView(launch);
              launch = null;
            }
            CookieManager.getInstance().flush();
          }
        });
    home.setWebChromeClient(
        new WebChromeClient() {
          @Override
          public boolean onJsPrompt(
              WebView v, String url, String message, String command, JsPromptResult result) {
            if (!homeDocument() || !(origin + PATH + "index.html").equals(url)) {
              result.cancel();
              return true;
            }
            if ("bluelayer-device".equals(message)) {
              result.confirm(television() ? "tv" : "phone");
              return true;
            }
            if ("bluelayer-status".equals(message)) {
              result.confirm(engine().status());
              return true;
            }
            if ("bluelayer-network".equals(message)) {
              try {
                org.json.JSONObject data = new org.json.JSONObject(command);
                result.confirm();
                home.post(
                    () -> {
                      if (homeDocument()) coreCommand(data);
                    });
              } catch (org.json.JSONException e) {
                result.cancel();
              }
              return true;
            }
            if (!"bluelayer-account-action".equals(message)) {
              result.cancel();
              return true;
            }
            if (television()
                && java.util.Arrays.asList("recharge", "shop", "invite").contains(command)) {
              result.cancel();
              return true;
            }
            if (command != null && command.startsWith("close:")) {
              String ticket = command.substring(6);
              result.confirm();
              home.post(() -> { if (ticket.equals(portalTicket)) dismissPortal(); });
              return true;
            }
            if (portal != null || !java.util.Arrays.asList("register", "recharge", "shop",
                "reset", "support", "notice", "invite").contains(command)) {
              result.cancel();
              return true;
            }
            String ticket = java.util.UUID.randomUUID().toString();
            result.confirm(ticket);
            home.post(() -> {
              if (homeDocument() && !isDestroyed()) openPortal(command, ticket);
            });
            return true;
          }
        });
    home.loadUrl(origin + PATH + "index.html");
  }

  private void external(Uri u) {
    String scheme = u.getScheme();
    Intent i = new Intent(Intent.ACTION_VIEW, u);
    if ("alipays".equals(scheme)) i.setPackage("com.eg.android.AlipayGphone");
    else if ("weixin".equals(scheme)) i.setPackage("com.tencent.mm");
    else if (!"https".equals(scheme)) return;
    try {
      startActivity(i);
    } catch (android.content.ActivityNotFoundException e) {
      Toast.makeText(this, "此设备没有可用的支付应用或浏览器", Toast.LENGTH_SHORT).show();
    }
  }

  private String receiptPage(String url) {
    if (television() || !same(url)) return "";
    String path = Uri.parse(url).getEncodedPath();
    if ("register".equals(overlay)) return "/auth/register".equals(path) ? "register" : "";
    if (!"shop".equals(overlay) && !"recharge".equals(overlay)) return "";
    if ("/user/code".equals(path) || "/user/clientcode".equals(path)) return "recharge";
    if ("/user/shop".equals(path) || "/user/clientshop".equals(path)
        || pref.getString("shop", "/user/shop").equals(path)) return "shop";
    return "";
  }

  private static String quote(String value) { return org.json.JSONObject.quote(value); }

  private void observePortal(WebView view, String url, String ticket) {
    if (view != web || !ticket.equals(portalTicket) || url == null || !url.equals(view.getUrl())) return;
    String kind = receiptPage(url);
    if (kind.isEmpty()) return;
    if (observerScript == null) {
      try (InputStream in = getAssets().open("portal-observer.js");
           ByteArrayOutputStream out = new ByteArrayOutputStream()) {
        byte[] bytes = new byte[4096];
        int count;
        while ((count = in.read(bytes)) != -1) out.write(bytes, 0, count);
        observerScript = out.toString("UTF-8");
      } catch (IOException e) { return; }
    }
    signal("portalPage(" + quote(ticket) + "," + quote(kind) + ")");
    view.evaluateJavascript(observerScript + "(" + quote(kind) + "," + quote(origin) + ","
        + quote(Uri.parse(url).getEncodedPath()) + "," + quote("bluelayer-receipt-" + ticket) + ")", null);
  }

  private void openPortal(String kind, String ticket) {
    if (portal != null) return;
    overlay = kind;
    portalTicket = ticket;
    portal = new LinearLayout(this);
    portal.setOrientation(LinearLayout.VERTICAL);
    portal.setBackgroundColor(Color.WHITE);
    LinearLayout bar = new LinearLayout(this);
    bar.setGravity(16);
    portal.addView(bar, -1, dp(52));
    Button back = new Button(this);
    back.setText("返回");
    bar.addView(back);
    back.setOnClickListener(v -> dismissPortal());
    TextView title = new TextView(this);
    String label, path;
    switch (kind) {
      case "register":
        label = getString(R.string.portal_register_title);
        path = "/auth/register";
        break;
      case "recharge":
        label = getString(R.string.portal_recharge_title);
        path = "/user/code";
        break;
      case "shop":
        label = getString(R.string.portal_shop_title);
        path = pref.getString("shop", "/user/shop");
        break;
      case "support":
        label = "客服中心";
        path = "/user/ticket";
        break;
      case "notice":
        label = "公告";
        path = "/user/announcement";
        break;
      case "invite":
        label = "邀请返利";
        path = "/user/invite";
        break;
      default:
        label = "找回密码";
        path = "/password/reset";
    }
    title.setText(label);
    title.setTextSize(17);
    title.setTextColor(Color.rgb(23, 47, 78));
    bar.addView(title);
    web = makeWeb();
    web.setWebChromeClient(new WebChromeClient() {
      @Override
      public boolean onJsPrompt(WebView view, String url, String message, String event, JsPromptResult result) {
        if (!("bluelayer-receipt-" + ticket).equals(message))
          return super.onJsPrompt(view, url, message, event, result);
        String page = receiptPage(url);
        boolean allowed = view == web && ticket.equals(portalTicket) && !page.isEmpty()
            && url.equals(view.getUrl()) && (page.equals(event) || ("recharge".equals(page)
                && event != null && event.matches("order:[a-fA-F0-9]{8}")));
        result.confirm();
        if (allowed) view.post(() -> {
          if (view == web && ticket.equals(portalTicket))
            signal("portalEvent(" + quote(ticket) + "," + quote(page) + "," + quote(event) + ")");
        });
        return true;
      }
    });
    boolean showLoad = !television()
        && ("register".equals(kind) || "recharge".equals(kind) || "shop".equals(kind));
    final PortalPageView page = showLoad ? new PortalPageView(this, web, title, kind, origin + path) : null;
    portal.addView(page == null ? web : page, -1, -1);
    root.addView(portal);
    web.setWebViewClient(
        new WebViewClient() {
          @Override
          public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest request) {
            if (page != null && request.isForMainFrame() && "GET".equals(request.getMethod())) {
              String url = request.getUrl().toString();
              long serial = page.navigationId();
              // WebView can wait for response headers before delivering onPageStarted.
              v.post(() -> {
                if (v == web && serial == page.navigationId()) page.requested(url, receiptPage(url));
              });
            }
            return null;
          }

          @Override
          public void onPageStarted(WebView v, String url, android.graphics.Bitmap icon) {
            if (v == web && page != null && same(url)) page.started(url, receiptPage(url));
          }

          @Override
          public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
            if (v != web) return true;
            if (!r.isForMainFrame()) return false;
            Uri u = r.getUrl();
            String url = u.toString();
            if (url.equals("rocket://close") && "register".equals(overlay)) {
              // The phone observes the POST result before the panel's optional success link.
              if (television() && v == web) dismissPortal();
              return true;
            }
            if (same(url) && u.getPath() != null && !u.getPath().startsWith(PATH)) {
              if (page != null && "GET".equals(r.getMethod())) page.requested(url, receiptPage(url));
              return false;
            }
            external(u);
            return true;
          }

          @Override
          public void onPageCommitVisible(WebView v, String url) {
            observePortal(v, url, ticket);
          }

          @Override
          public void onPageFinished(WebView v, String url) {
            if (v == web) {
              observePortal(v, url, ticket);
              if (page != null && same(url)) page.finished(url, receiptPage(url));
              CookieManager.getInstance().flush();
              signal("refresh()");
            }
          }

          @Override
          public void onReceivedError(WebView v, WebResourceRequest request, WebResourceError error) {
            if (v == web && page != null && request.isForMainFrame())
              page.mainFrameFailed(request.getUrl().toString(), R.string.portal_retry_hint);
          }

          @Override
          public void onReceivedHttpError(WebView v, WebResourceRequest request, WebResourceResponse response) {
            if (v == web && page != null && request.isForMainFrame())
              page.mainFrameFailed(request.getUrl().toString(), R.string.portal_server_error);
          }

          @Override
          public void onReceivedSslError(WebView v, SslErrorHandler handler, android.net.http.SslError error) {
            super.onReceivedSslError(v, handler, error);
            if (v == web && page != null) page.sslFailed(error.getUrl());
          }
        });
    if (page != null) page.open();
    else web.loadUrl(origin + path);
  }

  private void dismissPortal() {
    if (portal == null) return;
    String ticket = portalTicket;
    releasePortal();
    signal("returned(" + quote(ticket) + ")");
  }

  private void releasePortal() {
    WebView old = web;
    web = null;
    android.view.ViewGroup host = (android.view.ViewGroup) old.getParent();
    if (host instanceof PortalPageView) ((PortalPageView) host).close();
    root.removeView(portal);
    host.removeView(old);
    portal = null;
    overlay = "";
    portalTicket = "";
    old.stopLoading();
    old.destroy();
    CookieManager.getInstance().flush();
  }

  @Override
  public boolean dispatchKeyEvent(android.view.KeyEvent event) {
    if (!television()
        || web != null
        || !homeDocument()
        || (event.getFlags() & android.view.KeyEvent.FLAG_SOFT_KEYBOARD) != 0)
      return super.dispatchKeyEvent(event);
    int code;
    switch (event.getKeyCode()) {
      case android.view.KeyEvent.KEYCODE_DPAD_LEFT:
        code = 37;
        break;
      case android.view.KeyEvent.KEYCODE_DPAD_UP:
        code = 38;
        break;
      case android.view.KeyEvent.KEYCODE_DPAD_RIGHT:
        code = 39;
        break;
      case android.view.KeyEvent.KEYCODE_DPAD_DOWN:
        code = 40;
        break;
      case android.view.KeyEvent.KEYCODE_ENTER:
      case android.view.KeyEvent.KEYCODE_DPAD_CENTER:
        code = 13;
        break;
      default:
        return super.dispatchKeyEvent(event);
    }
    if (event.getAction() == android.view.KeyEvent.ACTION_DOWN
        && (code != 13 || event.getRepeatCount() == 0)) {
      home.evaluateJavascript(
          "window.netUI && window.netUI.remote(" + code + ")",
          v -> {
            if ("\"edit\"".equals(v)) {
              android.view.inputmethod.InputMethodManager keyboard =
                  (android.view.inputmethod.InputMethodManager)
                      getSystemService(INPUT_METHOD_SERVICE);
              keyboard.showSoftInput(
                  home, android.view.inputmethod.InputMethodManager.SHOW_IMPLICIT);
            }
          });
    }
    return true;
  }

  @Override
  public void onBackPressed() {
    if (web != null) {
      if (web.canGoBack()) web.goBack();
      else dismissPortal();
      return;
    }
    if (!homeDocument()) {
      super.onBackPressed();
      return;
    }
    home.evaluateJavascript(
        "window.accountApp && window.accountApp.back()",
        value -> {
          if (!"true".equals(value)) finish();
        });
  }

  @Override
  protected void onPause() {
    super.onPause();
    signal("pause()");
    CookieManager.getInstance().flush();
  }

  @Override
  protected void onResume() {
    super.onResume();
    signal("resume()");
  }

  @Override
  protected void onDestroy() {
    worker.shutdownNow();
    if (web != null) releasePortal();
    if (home != null) {
      root.removeView(home);
      home.destroy();
    }
    super.onDestroy();
  }
}
