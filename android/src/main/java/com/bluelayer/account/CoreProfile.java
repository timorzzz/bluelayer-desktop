package com.bluelayer.account;

import android.content.Context;
import android.util.AtomicFile;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.*;
import org.json.*;
import org.yaml.snakeyaml.LoaderOptions;
import org.yaml.snakeyaml.Yaml;
import org.yaml.snakeyaml.constructor.SafeConstructor;

/** SSPanel supplies the routes and policy. Android owns every local listener and the TUN. */
final class CoreProfile {
  static final int MAX = 7 * 1024 * 1024;

  static byte[] read(InputStream in, int limit) throws IOException {
    try (InputStream input = in;
        ByteArrayOutputStream out = new ByteArrayOutputStream()) {
      byte[] buf = new byte[16384];
      int n;
      while ((n = input.read(buf)) != -1) {
        if (out.size() + n > limit) throw new IOException("响应过大");
        out.write(buf, 0, n);
      }
      return out.toByteArray();
    }
  }

  static void atomic(File file, byte[] data) throws IOException {
    AtomicFile f = new AtomicFile(file);
    FileOutputStream os = f.startWrite();
    try {
      os.write(data);
      f.finishWrite(os);
    } catch (IOException e) {
      f.failWrite(os);
      throw e;
    }
  }

  static String digest(String s) throws Exception {
    byte[] data = MessageDigest.getInstance("SHA-256").digest(s.getBytes("UTF-8"));
    StringBuilder b = new StringBuilder();
    for (byte k : data) b.append(String.format(Locale.ROOT, "%02x", k & 255));
    return b.toString();
  }

  static byte[] download(String origin, String link) throws Exception {
    URI base = new URI(origin), input = base.resolve(link);
    if (input.getRawPath() == null
        || !input.getRawPath().startsWith("/")
        || input.getRawPath().startsWith("//")) throw new IOException("订阅地址无效");
    URL u =
        new URL(
            origin
                + input.getRawPath()
                + (input.getRawQuery() == null ? "" : "?" + input.getRawQuery()));
    for (int redirect = 0; redirect < 4; redirect++) {
      if (!"https".equals(u.getProtocol())) throw new IOException("订阅需要 HTTPS");
      HttpURLConnection c = (HttpURLConnection) u.openConnection();
      c.setConnectTimeout(8000);
      c.setReadTimeout(20000);
      c.setInstanceFollowRedirects(false);
      c.setRequestProperty("User-Agent", "clash-verge/v2.4.0");
      c.setRequestProperty("Cache-Control", "no-cache");
      try {
        int status = c.getResponseCode();
        if (status >= 300 && status < 400) {
          String loc = c.getHeaderField("Location");
          if (loc == null) break;
          u = new URL(u, loc);
          continue;
        }
        if (status != 200) throw new IOException("订阅服务暂时不可用");
        return read(c.getInputStream(), MAX);
      } finally {
        c.disconnect();
      }
    }
    throw new IOException("订阅重定向失败");
  }

  static JSONObject parse(byte[] bytes) throws Exception {
    LoaderOptions opt = new LoaderOptions();
    opt.setMaxAliasesForCollections(50);
    opt.setCodePointLimit(MAX);
    Object value =
        new Yaml(new SafeConstructor(opt)).load(new String(bytes, StandardCharsets.UTF_8));
    if (!(value instanceof Map)) throw new IOException("订阅格式无效");
    JSONObject original = new JSONObject((Map) value), out = new JSONObject();
    for (String k :
        new String[] {
          "proxies",
          "proxy-groups",
          "proxy-providers",
          "rule-providers",
          "rules",
          "sub-rules",
          "dns",
          "hosts",
          "geodata-mode",
          "ipv6",
          "unified-delay",
          "tcp-concurrent",
          "global-client-fingerprint"
        }) if (original.has(k)) out.put(k, original.get(k));
    JSONArray nodes = out.optJSONArray("proxies");
    JSONObject providers = out.optJSONObject("proxy-providers");
    if ((nodes == null || nodes.length() == 0) && (providers == null || providers.length() == 0))
      throw new IOException("订阅没有线路");
    if (nodes != null && nodes.length() == 1 && (providers == null || providers.length() == 0)) {
      String n = nodes.getJSONObject(0).optString("name");
      if (n.matches(".*(提示线路|套餐.{0,6}(过期|到期)|订阅.{0,6}(过期|到期)).*"))
        throw new IOException("套餐已到期，请刷新账户");
    }
    for (String type : new String[] {"proxy-providers", "rule-providers"}) {
      JSONObject ps = out.optJSONObject(type);
      if (ps == null) continue;
      Iterator<String> it = ps.keys();
      while (it.hasNext()) {
        String k = it.next();
        JSONObject v = ps.getJSONObject(k);
        if ("http".equals(v.optString("type"))) v.put("path", "./providers/" + digest(type + k));
      }
    }
    return out;
  }

  static void assets(Context c, File dir) throws Exception {
    for (String name : c.getAssets().list("core")) {
      File f = new File(dir, name);
      if (f.isFile() && f.length() > 0) continue;
      AtomicFile destination = new AtomicFile(f);
      FileOutputStream out = destination.startWrite();
      try (InputStream in = c.getAssets().open("core/" + name)) {
        byte[] buf = new byte[32768];
        int count;
        while ((count = in.read(buf)) != -1) out.write(buf, 0, count);
        destination.finishWrite(out);
      } catch (IOException error) {
        destination.failWrite(out);
        throw error;
      }
    }
  }

  // Android's JSON writer escapes slashes. Emit real YAML for Mihomo's YAML parser.
  private static Object yamlValue(Object item) throws JSONException {
    if (item instanceof JSONObject) {
      Map<String, Object> values = new LinkedHashMap<>();
      JSONObject j = (JSONObject) item;
      for (Iterator<String> it = j.keys(); it.hasNext(); ) {
        String name = it.next();
        values.put(name, yamlValue(j.get(name)));
      }
      return values;
    }
    if (item instanceof JSONArray) {
      List<Object> values = new ArrayList<>();
      JSONArray a = (JSONArray) item;
      for (int i = 0; i < a.length(); i++) values.add(yamlValue(a.get(i)));
      return values;
    }
    return item == JSONObject.NULL ? null : item;
  }

  static byte[] yaml(JSONObject config) throws Exception {
    org.yaml.snakeyaml.DumperOptions opts = new org.yaml.snakeyaml.DumperOptions();
    opts.setDefaultFlowStyle(org.yaml.snakeyaml.DumperOptions.FlowStyle.BLOCK);
    opts.setSplitLines(false);
    return new Yaml(opts).dump(yamlValue(config)).getBytes(StandardCharsets.UTF_8);
  }

  private static List<android.net.Network> physicalNetworks(android.net.ConnectivityManager cm) {
    Set<android.net.Network> candidates = new LinkedHashSet<>();
    candidates.add(cm.getActiveNetwork());
    Collections.addAll(candidates, cm.getAllNetworks());
    List<android.net.Network> networks = new ArrayList<>();
    for (android.net.Network n : candidates) {
      if (n == null) continue;
      android.net.NetworkCapabilities caps = cm.getNetworkCapabilities(n);
      if (caps != null && caps.hasCapability(android.net.NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
          && caps.hasCapability(android.net.NetworkCapabilities.NET_CAPABILITY_INTERNET)) networks.add(n);
    }
    return networks;
  }

  static android.net.Network preferredPhysicalNetwork(android.net.ConnectivityManager cm) {
    List<android.net.Network> networks = physicalNetworks(cm);
    return networks.isEmpty() ? null : networks.get(0);
  }

  static List<String> uplinkDns(Context app) {
    android.net.ConnectivityManager cm =
        (android.net.ConnectivityManager) app.getSystemService(Context.CONNECTIVITY_SERVICE);
    for (android.net.Network network : physicalNetworks(cm)) {
      android.net.LinkProperties props = cm.getLinkProperties(network);
      if (props == null) continue;
      List<String> result = new ArrayList<>();
      for (InetAddress address : props.getDnsServers()) {
        if (!address.isAnyLocalAddress() && !address.isLoopbackAddress() && !address.isLinkLocalAddress())
          result.add(address.getHostAddress());
      }
      if (!result.isEmpty()) return result;
    }
    return Collections.emptyList();
  }

  // The standalone Android core cannot obtain netd's per-network DNS from /etc/resolv.conf.
  // Resolve upstream node names outside the VPN, including emulator DNS gateways.
  private static void androidDns(JSONObject dns, List<String> uplink) throws JSONException {
    if (uplink.isEmpty()) return;
    for (String field : new String[]{"nameserver", "fallback", "default-nameserver",
        "proxy-server-nameserver", "direct-nameserver"}) {
      JSONArray supplied = dns.optJSONArray(field);
      if (supplied == null || supplied.length() == 0) {
        if (field.equals("default-nameserver")) dns.put(field, new JSONArray(uplink));
        if (field.equals("proxy-server-nameserver")) {
          LinkedHashSet<String> servers = new LinkedHashSet<>(uplink);
          JSONArray primary = dns.optJSONArray("nameserver");
          if (primary != null) {
            for (int i = 0; i < primary.length(); i++) {
              String resolver = primary.getString(i);
              // A resolver routed through a proxy cannot bootstrap that same proxy.
              if (resolver.indexOf('#') < 0 && !resolver.startsWith("rcode://")) servers.add(resolver);
            }
          }
          dns.put(field, new JSONArray(servers));
        }
        continue;
      }
      JSONArray resolved = new JSONArray();
      for (int i = 0; i < supplied.length(); i++) {
        String item = supplied.getString(i);
        if (item.equalsIgnoreCase("system") || item.equalsIgnoreCase("system://")) {
          for (String address : uplink) resolved.put(address);
        } else resolved.put(item);
      }
      dns.put(field, resolved);
    }
  }

  // Only retry hostname-based nodes whose subscription already permits unencrypted DNS.
  static boolean canRetryNodeDns(JSONObject profile, String node, List<String> uplink) {
    return !uplink.isEmpty() && permitsNodeDnsRetry(profile, node);
  }

  static boolean permitsNodeDnsRetry(JSONObject profile, String node) {
    JSONObject dns = profile.optJSONObject("dns");
    if (dns != null && dns.has("proxy-server-nameserver-policy")) return false;
    JSONArray bootstrap = dns == null ? null : dns.optJSONArray("proxy-server-nameserver");
    if (bootstrap == null || bootstrap.length() == 0) return false;
    boolean plain = false;
    for (int i = 0; i < bootstrap.length(); i++) {
      String item = bootstrap.optString(i);
      if (item.indexOf('#') < 0 && (item.matches("[0-9.]+") || item.matches("[0-9a-fA-F:]*:[0-9a-fA-F:]+")
          || item.equals("system") || item.equals("system://") || item.startsWith("udp://")
          || item.startsWith("tcp://"))) plain = true;
    }
    if (!plain) return false;
    String host = nodeHost(profile, node);
    return !host.isEmpty() && host.indexOf(':') < 0 && !host.matches("[0-9.]+");
  }

  private static String nodeHost(JSONObject profile, String selected) {
    JSONArray nodes = profile.optJSONArray("proxies");
    if (nodes != null) for (int i = 0; i < nodes.length(); i++) {
      JSONObject proxy = nodes.optJSONObject(i);
      if (proxy != null && selected.equals(proxy.optString("name"))) return proxy.optString("server");
    }
    return "";
  }

  // Ask Android's resolver on the actual underlying network. Preserve SNI, per-node options,
  // the original subscription and any host mappings already specified by the provider.
  static JSONObject resolveSelectedHost(Context app, JSONObject profile, String selected) throws JSONException {
    String host = nodeHost(profile, selected);
    JSONObject dns = profile.optJSONObject("dns"), hosts = profile.optJSONObject("hosts");
    if (host.isEmpty() || dns != null && !dns.optBoolean("use-hosts", true)) return null;
    if (hosts != null) for (Iterator<String> keys = hosts.keys(); keys.hasNext();) {
      String key = keys.next().toLowerCase(Locale.ROOT), name = host.toLowerCase(Locale.ROOT);
      if (key.equals(name) || key.startsWith(".") && (name.endsWith(key) || name.equals(key.substring(1)))
          || key.indexOf('*') >= 0 || key.startsWith("+.") && (name.endsWith(key.substring(1))
              || name.equals(key.substring(2)))) return null;
    }
    android.net.ConnectivityManager cm = (android.net.ConnectivityManager) app.getSystemService(Context.CONNECTIVITY_SERVICE);
    for (android.net.Network network : physicalNetworks(cm)) {
      try {
        JSONArray addresses = new JSONArray();
        for (InetAddress ip : network.getAllByName(host)) {
          if (!ip.isAnyLocalAddress() && !ip.isMulticastAddress() && !ip.isLinkLocalAddress())
            addresses.put(ip.getHostAddress());
        }
        if (addresses.length() > 0) {
          JSONObject result = hosts == null ? new JSONObject() : new JSONObject(hosts.toString());
          return result.put(host, addresses);
        }
      } catch (UnknownHostException unavailable) { /* Try the next available underlying network. */ }
    }
    return null;
  }

  static JSONObject runtime(
      JSONObject original, boolean tun, String mode, int api, int mixed, String secret, List<String> uplink, boolean retryNodeDns)
      throws Exception {
    JSONObject cfg = new JSONObject(original.toString());
    cfg.put("external-controller", "127.0.0.1:" + api);
    cfg.put("secret", secret);
    cfg.put("allow-lan", false);
    cfg.put("mixed-port", mixed);
    cfg.put("authentication", new JSONArray().put("app:" + secret));
    cfg.put("skip-auth-prefixes", new JSONArray());
    cfg.put("mode", mode);
    cfg.put("log-level", "warning");
    cfg.put("find-process-mode", "off");
    cfg.put("profile", new JSONObject().put("store-selected", false).put("store-fake-ip", false));
    JSONObject dns = cfg.optJSONObject("dns");
    if (dns == null) dns = new JSONObject();
    dns.remove("listen");
    dns.put("enable", true);
    if (!dns.has("nameserver"))
      dns.put(
          "nameserver",
          new JSONArray().put("https://dns.alidns.com/dns-query").put("https://1.1.1.1/dns-query"));
    androidDns(dns, uplink);
    if (retryNodeDns && !uplink.isEmpty()) dns.put("proxy-server-nameserver", new JSONArray(uplink));
    cfg.put("dns", dns);
    JSONObject t =
        new JSONObject()
            .put("enable", tun)
            .put("stack", "gvisor")
            .put("auto-route", false)
            .put("auto-redirect", false)
            .put("auto-detect-interface", false)
            .put("mtu", 1500)
            .put("inet4-address", new JSONArray().put("172.19.0.1/30"))
            .put("inet6-address", new JSONArray().put("fdfe:dcba:9876::1/126"))
            .put("dns-hijack", new JSONArray().put("any:53").put("tcp://any:53"));
    if (tun) t.put("file-descriptor", 3);
    cfg.put("tun", t);
    return cfg;
  }
}
