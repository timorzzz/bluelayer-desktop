package com.bluelayer.account;

import android.content.SharedPreferences;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashSet;
import java.util.concurrent.*;
import org.json.JSONArray;
import org.json.JSONObject;

final class Panel {
  private static final String[] CONFIG = {
    "https://blue-1417110065.cos.ap-guangzhou.myqcloud.com/config/loginconfig/login.json",
    "https://blue111link.oss-cn-beijing.aliyuncs.com/config/url/login.json"
  };

  static String origin(String raw) {
    try {
      URI u = new URI(raw);
      if (!"https".equalsIgnoreCase(u.getScheme())
          || u.getHost() == null
          || u.getRawUserInfo() != null) return "";
      return new URI(
              "https",
              null,
              u.getHost().toLowerCase(java.util.Locale.ROOT),
              u.getPort() == 443 ? -1 : u.getPort(),
              null,
              null,
              null)
          .toASCIIString();
    } catch (Exception ignored) {
      return "";
    }
  }

  private static JSONObject read(String url) throws Exception {
    HttpURLConnection conn = (HttpURLConnection) new URL(url).openConnection();
    conn.setConnectTimeout(7000);
    conn.setReadTimeout(15000);
    conn.setInstanceFollowRedirects(false);
    try {
      if (conn.getResponseCode() != 200) throw new java.io.IOException();
      try (InputStream in = conn.getInputStream();
          ByteArrayOutputStream out = new ByteArrayOutputStream()) {
        int n;
        byte[] buf = new byte[4096];
        while ((n = in.read(buf)) != -1) {
          if (out.size() + n > 524288) throw new java.io.IOException();
          out.write(buf, 0, n);
        }
        return new JSONObject(new String(out.toByteArray(), StandardCharsets.UTF_8));
      }
    } finally {
      conn.disconnect();
    }
  }

  private static boolean usable(String origin) {
    try {
      JSONObject info = read(origin + "/v1/config");
      return info.has("login") || info.has("levelDesc") || info.optJSONArray("nav") != null;
    } catch (Exception ignored) {
      return false;
    }
  }

  static String select(SharedPreferences pref) throws Exception {
    String last = origin(pref.getString("origin", ""));
    if (!last.isEmpty() && usable(last)) return last;
    LinkedHashSet<String> candidates = new LinkedHashSet<>();
    for (String url : CONFIG) {
      try {
        JSONObject cfg = read(url);
        JSONArray arr = cfg.getJSONArray("panels");
        String shop = cfg.optString("purchase_path", "/user/shop");
        if (shop.matches("/user/[a-zA-Z0-9_/-]+")) pref.edit().putString("shop", shop).apply();
        for (int i = 0; i < arr.length(); i++) {
          String normalized = origin(arr.optString(i));
          if (!normalized.isEmpty() && !normalized.equals(last)) candidates.add(normalized);
        }
      } catch (Exception ignored) {
        continue;
      }
      if (!candidates.isEmpty()) {
        ExecutorService probes = Executors.newFixedThreadPool(Math.min(4, candidates.size()));
        CompletionService<String> done = new ExecutorCompletionService<>(probes);
        try {
          for (String candidate : candidates) done.submit(() -> usable(candidate) ? candidate : "");
          for (int i = 0; i < candidates.size(); i++) {
            String selected = done.take().get();
            if (!selected.isEmpty()) {
              pref.edit().putString("origin", selected).apply();
              return selected;
            }
          }
        } finally {
          probes.shutdownNow();
        }
      }
      candidates.clear();
    }
    throw new java.io.IOException();
  }
}
