package com.bluelayer.account;

import android.net.Uri;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import org.json.*;

final class Controller {
  final String secret = UUID.randomUUID().toString();
  final int port, mixed;

  Controller() throws IOException {
    try (ServerSocket a = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"));
        ServerSocket b = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))) {
      port = a.getLocalPort();
      mixed = b.getLocalPort();
    }
  }

  HttpURLConnection open(String path) throws IOException {
    HttpURLConnection c =
        (HttpURLConnection)
            new URL("http://127.0.0.1:" + port + path).openConnection(Proxy.NO_PROXY);
    c.setConnectTimeout(1800);
    c.setReadTimeout(9000);
    c.setUseCaches(false);
    c.setRequestProperty("Authorization", "Bearer " + secret);
    return c;
  }

  JSONObject call(String path, String method, JSONObject body) throws Exception {
    return call(path, method, body, 9000);
  }

  private JSONObject call(String path, String method, JSONObject body, int readTimeout) throws Exception {
    HttpURLConnection c = open(path);
    try {
      c.setReadTimeout(readTimeout);
      c.setRequestMethod(method);
      if (body != null) {
        c.setDoOutput(true);
        c.setRequestProperty("Content-Type", "application/json");
        try (OutputStream o = c.getOutputStream()) {
          o.write(body.toString().getBytes("UTF-8"));
        }
      }
      int status = c.getResponseCode();
      if (status < 200 || status >= 300) throw new IOException("内核请求未完成");
      if (status == 204) return new JSONObject();
      byte[] b = CoreProfile.read(c.getInputStream(), 4 * 1024 * 1024);
      return b.length == 0
          ? new JSONObject()
          : new JSONObject(new String(b, StandardCharsets.UTF_8));
    } finally {
      c.disconnect();
    }
  }

  JSONObject get(String path) throws Exception {
    return call(path, "GET", null);
  }

  void select(String group, String node) throws Exception {
    call("/proxies/" + Uri.encode(group), "PUT", new JSONObject().put("name", node));
  }

  void mode(String mode) throws Exception {
    call("/configs", "PATCH", new JSONObject().put("mode", mode));
  }

  int delay(String node) throws Exception {
    return diagnostic("latency", node, 13000).getInt("delay");
  }

  JSONObject diagnostic(String kind, String node, int timeout) throws Exception {
    return call("/proxies/bluelayer/" + kind, "POST", new JSONObject().put("name", node), timeout);
  }

  int delay(String node, String target, String expected) throws Exception {
    return get("/proxies/" + Uri.encode(node) + "/delay?timeout=4500&expected=" + expected
            + "&url=" + Uri.encode(target)).getInt("delay");
  }

  static final class OutboundUnavailable extends IOException {
    OutboundUnavailable(String reason) { super(reason); }
  }

  private String verifyExit(String node) {
    HttpURLConnection c = null;
    try {
      c = open("/proxies/bluelayer/verify");
      c.setReadTimeout(18000);
      c.setRequestMethod("POST");
      c.setDoOutput(true);
      c.setRequestProperty("Content-Type", "application/json");
      try (OutputStream out = c.getOutputStream()) {
        out.write(new JSONObject().put("name", node).toString().getBytes(StandardCharsets.UTF_8));
      }
      if (c.getResponseCode() == 200) {
        byte[] result = CoreProfile.read(c.getInputStream(), 2048);
        return new JSONObject(new String(result, StandardCharsets.UTF_8)).optString("stage", "control");
      }
    } catch (Exception unavailable) {
      // The independent delay checks can still confirm this route.
    } finally {
      if (c != null) c.disconnect();
    }
    return "control";
  }

  private String failureMessage(String reason) {
    String detail;
    switch (reason) {
      case "protect": detail = "系统未能将内核套接字排除在 VPN 外〔TV-PROTECT〕"; break;
      case "dns": detail = "节点域名解析失败〔TV-DNS〕"; break;
      case "route": detail = "底层网络没有到节点的路由〔TV-ROUTE〕"; break;
      case "refused": detail = "节点端口拒绝连接〔TV-TCP〕"; break;
      case "dial": detail = "与节点建立连接失败或超时〔TV-DIAL〕"; break;
      case "tls": detail = "连接节点时 TLS 验证或握手失败〔TV-TLS〕"; break;
      case "https": detail = "通过节点的 HTTPS 请求未完成〔TV-HTTPS〕"; break;
      case "response": detail = "出口检测服务未返回预期结果〔TV-CHECK〕"; break;
      case "selection": detail = "内核找不到所选线路〔TV-NODE〕"; break;
      default: detail = "内核未返回检测结果〔TV-CORE〕";
    }
    return detail + "，已断开 VPN";
  }

  void verifyOutbound(String node, String panel, boolean television) throws IOException {
    String proof = television ? verifyExit(node) : "";
    if ("ok".equals(proof)) return;
    String[][] targets = {
      {"https://www.gstatic.com/generate_204", "204"},
      {panel + "/v1/config", "200"},
      {"http://connectivitycheck.gstatic.com/generate_204", "204"}
    };
    for (String[] target : targets) {
      try {
        if (delay(node, target[0], target[1]) > 0) {
          // The delay endpoint can return a duration even for an unexpected HTTP status.
          JSONObject checks = get("/proxies/" + Uri.encode(node)).optJSONObject("extra");
          JSONObject result = checks == null ? null : checks.optJSONObject(target[0]);
          if (result != null && result.optBoolean("alive")) return;
        }
      } catch (Exception unavailable) {
        // Another destination can distinguish a blocked check from a failed node.
      }
    }
    throw new OutboundUnavailable(television ? failureMessage(proof) : "线路连通测试失败，已断开 VPN。请换一条线路重试。");
  }
}
