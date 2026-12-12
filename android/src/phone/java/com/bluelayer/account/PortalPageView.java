package com.bluelayer.account;

import android.content.Context;
import android.net.Uri;
import android.view.View;
import android.webkit.WebView;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.TextView;

/** Keeps a single, attached WebView drawing underneath an opaque loading view. */
final class PortalPageView extends FrameLayout {
  private enum State { OPENING, LOADING, READY, FAILED, CLOSED }

  private final WebView web;
  private final View cover, spinner;
  private final TextView heading, status, detail;
  private final Button retry;
  private final boolean focusable, touchFocusable;
  private State state;
  private String entry, document, failedDocument = "";
  private int pageName, failureReason;
  private volatile long navigation;
  private final Runnable checkFrame = this::requestFrame;
  private final Runnable showSlow = () -> showRetry(R.string.portal_slow);

  PortalPageView(Context context, WebView web, TextView heading, String kind, String url) {
    super(context);
    this.web = web;
    this.heading = heading;
    focusable = web.isFocusable();
    touchFocusable = web.isFocusableInTouchMode();
    addView(web);
    cover = inflate(context, R.layout.portal_loading, null);
    addView(cover);
    spinner = cover.findViewById(R.id.portal_spinner);
    status = cover.findViewById(R.id.portal_status);
    detail = cover.findViewById(R.id.portal_load_detail);
    retry = cover.findViewById(R.id.portal_retry);
    setSection(kind, url);
    retry.setOnClickListener(v -> open());
  }

  // A retry always opens the panel form with a GET. Never reload a payment or form POST.
  void open() {
    failedDocument = "";
    showLoading(entry, State.OPENING);
    web.loadUrl(entry);
  }

  private void setSection(String kind, String url) {
    if ("register".equals(kind)) {
      pageName = R.string.portal_register_page;
      heading.setText(R.string.portal_register_title);
    } else if ("recharge".equals(kind)) {
      pageName = R.string.portal_recharge_page;
      heading.setText(R.string.portal_recharge_title);
    } else if ("shop".equals(kind)) {
      pageName = R.string.portal_shop_page;
      heading.setText(R.string.portal_shop_title);
    } else return;
    entry = Uri.parse(url).buildUpon().clearQuery().fragment(null).build().toString();
  }

  long navigationId() { return navigation; }

  void requested(String url, String kind) {
    String target = documentUrl(url);
    if (state == State.CLOSED || kind.isEmpty() || target.equals(document) || target.equals(failedDocument)) return;
    failedDocument = "";
    setSection(kind, url);
    showLoading(url, State.OPENING);
  }

  void started(String url, String kind) {
    setSection(kind, url);
    if (documentUrl(url).equals(failedDocument)) {
      showFailure();
      return;
    }
    if (state == State.FAILED) failedDocument = "";
    showLoading(url, State.LOADING);
  }

  private static String documentUrl(String url) {
    if (url == null) return "";
    int fragment = url.indexOf('#');
    return fragment < 0 ? url : url.substring(0, fragment);
  }

  private void showLoading(String url, State next) {
    navigation++;
    state = next;
    document = documentUrl(url);
    removeCallbacks(checkFrame);
    removeCallbacks(showSlow);
    coverDocument();
    spinner.setVisibility(VISIBLE);
    detail.setVisibility(GONE);
    retry.setVisibility(GONE);
    status.setText(getResources().getString(R.string.portal_loading, getResources().getString(pageName)));
    postDelayed(showSlow, 12000);
  }

  void finished(String url, String kind) {
    String target = documentUrl(url);
    if (!target.equals(documentUrl(web.getUrl()))) return;
    // Some WebView versions report a main-frame HTTP error before the start/finish callbacks.
    if (target.equals(failedDocument)) {
      showFailure();
      return;
    }
    if (state != State.LOADING) return;
    // Redirects can finish at a different URL without a second onPageStarted.
    setSection(kind, url);
    document = target;
    requestFrame();
  }

  private void requestFrame() {
    if (state != State.LOADING) return;
    long serial = navigation;
    String target = document;
    web.evaluateJavascript("document.readyState === 'complete' && location.href.split('#')[0] === "
        + org.json.JSONObject.quote(target), ready -> {
      if (!current(serial, target)) return;
      removeCallbacks(checkFrame);
      if (!"true".equals(ready)) {
        postDelayed(checkFrame, 200);
        return;
      }
      web.postVisualStateCallback(serial, new WebView.VisualStateCallback() {
        @Override public void onComplete(long id) {
          if (!current(id, target)) return;
          state = State.READY;
          failedDocument = "";
          removeCallbacks(showSlow);
          cover.setVisibility(GONE);
          web.setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_AUTO);
          web.setFocusableInTouchMode(touchFocusable);
          web.setFocusable(focusable);
        }
      });
    });
  }

  private boolean current(long serial, String target) {
    return state == State.LOADING && navigation == serial && document.equals(target)
        && target.equals(documentUrl(web.getUrl()));
  }

  void mainFrameFailed(String url, int reason) {
    if (state == State.CLOSED || url == null) return;
    failedDocument = documentUrl(url);
    failureReason = reason;
    if (failedDocument.equals(document) || failedDocument.equals(documentUrl(web.getUrl()))) showFailure();
  }

  void sslFailed(String url) {
    // The SSL callback also fires for subresources and has no isForMainFrame flag.
    String target = documentUrl(url);
    if (target.equals(document) || target.equals(documentUrl(web.getUrl())))
      mainFrameFailed(url, R.string.portal_retry_hint);
  }

  private void coverDocument() {
    web.setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
    web.setFocusable(false);
    cover.setVisibility(VISIBLE);
  }

  private void showFailure() {
    document = failedDocument;
    state = State.FAILED;
    navigation++;
    removeCallbacks(checkFrame);
    removeCallbacks(showSlow);
    coverDocument();
    spinner.setVisibility(INVISIBLE);
    status.setText(getResources().getString(R.string.portal_failed, getResources().getString(pageName)));
    showRetry(failureReason);
  }

  private void showRetry(int reason) {
    detail.setText(reason);
    detail.setVisibility(VISIBLE);
    retry.setVisibility(VISIBLE);
  }

  void close() {
    state = State.CLOSED;
    navigation++;
    removeCallbacks(checkFrame);
    removeCallbacks(showSlow);
  }
}
