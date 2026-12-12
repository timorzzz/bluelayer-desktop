package com.bluelayer.account;

import android.content.*;
import android.os.*;
import android.util.AtomicFile;
import java.io.*;
import java.net.HttpURLConnection;
import java.util.*;
import java.util.concurrent.*;
import org.json.*;

final class Engine {
  static Engine instance;

  static synchronized Engine get(Context context) {
    if (instance == null) instance = new Engine(context.getApplicationContext());
    return instance;
  }

  final Context app;
  final File dir, cache;
  final SharedPreferences prefs;
  final ScheduledExecutorService worker = Executors.newSingleThreadScheduledExecutor();
  final ExecutorService io = Executors.newFixedThreadPool(5);
  final ExecutorService probes = Executors.newFixedThreadPool(3);
  volatile int latencyGeneration;
  Set<String> latencyScope = Collections.emptySet();
  int latencyDone, latencyTotal;
  String catalogState = "", catalogRegion = "";
  final Handler main = new Handler(Looper.getMainLooper());
  volatile String snapshot = "{}", stage = "idle";
  volatile Controller controller;
  static final class Rates {
    final Controller source;
    final long up, down, sampledAt;
    Rates(Controller source, long up, long down) {
      this.source = source;
      this.up = Math.max(0, up);
      this.down = Math.max(0, down);
      sampledAt = SystemClock.elapsedRealtime();
    }
  }
  private volatile Rates rates;
  private volatile int vpnGeneration;
  private int serviceStart;
  private long lastCoreRecovery;
  volatile int geoGeneration;
  volatile boolean checking;
  int pid, revision;
  boolean wantedVpn;
  String key = "", mode = "rule", group = "", error = "", source = "", origin = "";
  JSONObject profile, geo = new JSONObject();
  RouteTable table;
  JSONObject delays = new JSONObject();
  volatile TunnelService service;
  ParcelFileDescriptor tunnel;

  Engine(Context c) {
    app = c;
    prefs = c.getSharedPreferences("routes", 0);
    dir = new File(c.getNoBackupFilesDir(), "mihomo");
    dir.mkdirs();
    cache = new File(dir, "subscription.json");
    publish();
    worker.scheduleWithFixedDelay(
        () -> {
          if (pid > 0 && CoreProcess.reap(pid, false) != 0) {
            pid = 0;
            stopCore();
            long now = SystemClock.elapsedRealtime();
            if (service != null && tunnel != null && canResume()
                && (lastCoreRecovery == 0 || now - lastCoreRecovery >= 60000)) {
              lastCoreRecovery = now;
              releaseTunnel();
              stage = "connecting";
              publish();
              connectService(service, serviceStart, vpnGeneration, true, 0);
              return;
            }
            stage = "error";
            error = "内核已退出，请重新连接";
            endService();
            publish();
          }
        },
        2,
        2,
        TimeUnit.SECONDS);
  }

  void publish() {
    try {
      JSONObject s = new JSONObject();
      s.put("stage", stage)
          .put("ready", table != null)
          .put("mode", mode)
          .put("revision", ++revision)
          .put("error", error)
          .put("checking", checking)
          .put("latencyDone", latencyDone)
          .put("latencyTotal", latencyTotal)
          .put("catalogState", catalogState)
          .put("catalogRegion", catalogRegion)
          .put("geo", geo)
          .put("delays", delays)
          .put("group", table == null ? "🔰国外流量" : table.group)
          .put("selected", table == null ? "" : table.selected)
          .put("groups", table == null ? new JSONArray() : new JSONArray(table.groups))
          .put("nodes", table == null ? new JSONArray() : new JSONArray(table.paths.keySet()));
      snapshot = s.toString();
    } catch (JSONException ignored) {
    }
  }

  Rates currentRates() {
    Rates sample = rates;
    return sample != null && sample.source == controller
        && SystemClock.elapsedRealtime() - sample.sampledAt <= 3500 ? sample : null;
  }

  String status() {
    Rates sample = currentRates();
    long up = sample == null ? 0 : sample.up, down = sample == null ? 0 : sample.down;
    return "{\"state\":" + snapshot + ",\"up\":" + up + ",\"down\":" + down + "}";
  }

  void fail(String text) {
    error = text;
    publish();
  }

  void sync(String site, JSONObject d) {
    worker.execute(
        () -> {
          try {
            String account = d.optString("account"), link = d.optString("url");
            if (account.isEmpty() || link.isEmpty()) {
              if (!key.isEmpty() || prefs.contains("owner")) reset();
              return;
            }
            String id = CoreProfile.digest(site + "\n" + account + "\n" + link);
            if (!id.equals(prefs.getString("owner", ""))) {
              reset();
              prefs.edit().putString("owner", id).apply();
            }
            long expires = d.optLong("expiresAt", 0);
            if (prefs.getLong("entitlementUntil", 0) != expires)
              prefs.edit().putLong("entitlementUntil", expires).apply();
            // A service restored from disk knows its owner, but obtains the subscription URL
            // only after the panel confirms the currently signed-in account.
            source = link;
            origin = site;
            if (id.equals(key)
                && profile != null
                && System.currentTimeMillis() - prefs.getLong("updated", 0) < 86400000L) {
              if (pid == 0 && !wantedVpn) start(false);
              return;
            }
            boolean wasConnected = tunnel != null;
            key = id;
            mode = prefs.getString("mode", "rule");
            group = prefs.getString("group", "");
            boolean fresh =
                cache.exists()
                    && System.currentTimeMillis() - prefs.getLong("updated", 0) < 86400000L;
            if (!wasConnected) {
              stage = "loading";
              error = "";
              publish();
            }
            if (!fresh) {
              try {
                JSONObject update = CoreProfile.parse(CoreProfile.download(site, link));
                CoreProfile.atomic(cache, update.toString().getBytes("UTF-8"));
                delays = new JSONObject();
                prefs.edit().putLong("updated", System.currentTimeMillis()).apply();
              } catch (Exception e) {
                if (!cache.isFile() || e.getMessage() != null && e.getMessage().contains("套餐已到期"))
                  throw e;
              }
            }
            profile = readCachedProfile();
            start(wasConnected);
          } catch (Exception e) {
            stopCore();
            endService();
            stage = "error";
            fail(
                e.getMessage() != null && e.getMessage().contains("套餐已到期")
                    ? "套餐已到期，请刷新账户"
                    : "线路加载失败，请检查网络后重试");
          }
        });
  }

  private JSONObject readCachedProfile() throws Exception {
    return new JSONObject(new String(
        CoreProfile.read(new AtomicFile(cache).openRead(), CoreProfile.MAX * 2), "UTF-8"));
  }

  void retry() {
    worker.execute(
        () -> {
          if (source.isEmpty()) return;
          try {
            JSONObject d = new JSONObject();
            prefs.edit().remove("updated").apply();
            JSONObject update = CoreProfile.parse(CoreProfile.download(origin, source));
            CoreProfile.atomic(cache, update.toString().getBytes("UTF-8"));
            profile = update;
            delays = new JSONObject();
            prefs.edit().putLong("updated", System.currentTimeMillis()).apply();
            try {
              start(tunnel != null);
            } catch (Exception restartFailed) {
              stopCore();
              endService();
              restorePicker("线路重新加载后连接失败，请重新选择线路");
            }
          } catch (Exception e) {
            fail("刷新订阅失败，请稍后重试");
          }
        });
  }

  void reset() {
    stopCore();
    endService();
    profile = null;
    table = null;
    key = "";
    source = "";
    group = "";
    mode = "rule";
    stage = "idle";
    error = "";
    delays = new JSONObject();
    removeProfileFiles(dir);
    prefs.edit().clear().apply();
    publish();
  }

  void removeProfileFiles(File directory) {
    File[] files = directory.listFiles();
    if (files == null) return;
    for (File f : files) {
      if (f.isDirectory()) removeProfileFiles(f);
      if (!directory.equals(dir)
          || !Arrays.asList("geoip.dat", "geosite.dat", "geoip.metadb", "country.mmdb")
              .contains(f.getName())) f.delete();
    }
  }

  void clear() {
    forgetResume();
    worker.execute(this::reset);
  }

  void stopCore() {
    controller = null;
    geoGeneration++;
    geo = new JSONObject();
    rates = null;
    catalogState = catalogRegion = "";
    cancelLatency();
    if (pid > 0) {
      CoreProcess.terminate(pid);
      CoreProcess.reap(pid, true);
      pid = 0;
    }
  }

  private boolean television() { return app.getPackageName().endsWith(".tv"); }

  void start(boolean vpn) throws Exception {
    List<String> uplink = CoreProfile.uplinkDns(app);
    try {
      startCore(vpn, uplink, false, null);
    } catch (Controller.OutboundUnavailable unreachable) {
      if (!vpn) throw unreachable;
      retryNodeDns(uplink, unreachable);
    }
  }

  private void retryNodeDns(List<String> uplink, Controller.OutboundUnavailable initial) throws Exception {
    if (table == null || !CoreProfile.permitsNodeDnsRetry(profile, table.selected)) throw initial;
    if (!television() && uplink.isEmpty()) throw initial;
    JSONObject hostOverride = null;
    if (television()) {
      final JSONObject original = profile;
      final String selected = table.selected;
      Future<JSONObject> resolved = io.submit(() -> CoreProfile.resolveSelectedHost(app, original, selected));
      try { hostOverride = resolved.get(3, TimeUnit.SECONDS); }
      catch (ExecutionException | TimeoutException unavailable) { resolved.cancel(true); }
    }
    if (uplink.isEmpty() && hostOverride == null) throw initial;
    startCore(true, uplink, true, hostOverride);
  }

  private void startCore(boolean vpn, List<String> uplink, boolean retryNodeDns, JSONObject hostOverride) throws Exception {
    stopCore();
    stage = vpn ? "connecting" : "loading";
    publish();
    CoreProfile.assets(app, dir);
    Controller api = new Controller();
    File cfg = new File(dir, "runtime.yaml");
    JSONObject config = CoreProfile.runtime(profile, vpn, mode, api.port, api.mixed, api.secret, uplink, retryNodeDns);
    if (hostOverride != null) config.put("hosts", hostOverride);
    CoreProfile.atomic(cfg, CoreProfile.yaml(config));
    pid =
        CoreProcess.spawn(
            new File(app.getApplicationInfo().nativeLibraryDir, "libmihomo.so").getPath(),
            dir.getPath(),
            cfg.getPath(),
            vpn ? tunnel.getFd() : -1, vpn && television() ? service.protectionSocket() : null);
    if (pid <= 0) throw new IOException("内核启动失败");
    // Mihomo can serve /version before subscription groups have finished loading.
    // Publish readiness only after a real line can be selected.
    controller = api;
    long deadline = SystemClock.elapsedRealtime() + 60000;
    RouteTable loaded = null;
    while (SystemClock.elapsedRealtime() < deadline) {
      if (CoreProcess.reap(pid, false) != 0) {
        pid = 0;
        break;
      }
      try {
        RouteTable next = readRoutes(api);
        if (!next.selected.isEmpty()
            && (!vpn || api.get("/configs").getJSONObject("tun").optBoolean("enable"))) {
          next.choose(api, next.selected);
          loaded = next;
          break;
        }
      } catch (Exception initializing) {
        /* The controller or group providers may still be starting. */
      }
      Thread.sleep(300);
    }
    if (loaded == null) throw new IOException(vpn ? "Mihomo 未接管虚拟网卡" : "Mihomo 未加载可选线路");
    table = loaded;
    if (vpn) api.verifyOutbound(table.selected, origin, television());
    stage = vpn ? "connected" : "ready";
    error = "";
    publish();
    if (vpn) {
      watchTraffic(api);
      locate();
    }
    if (television()) measureLatency(false);
  }

  RouteTable readRoutes(Controller api) throws Exception {
    return new RouteTable(
        api.get("/proxies").getJSONObject("proxies"),
        profile,
        mode,
        group,
        prefs.getString("line:" + mode + ":" + group, ""));
  }

  void rebuildRoutes() throws Exception {
    table = readRoutes(controller);
    if (!table.selected.isEmpty()) table.choose(controller, table.selected);
  }

  void configure(String kind, String value) {
    worker.execute(
        () -> {
          if (controller == null || table == null) return;
          try {
            if ("mode".equals(kind)) {
              if (!"global".equals(value) && !"rule".equals(value)) return;
              controller.mode(value);
              mode = value;
              prefs.edit().putString("mode", mode).apply();
              rebuildRoutes();
            }
            if ("group".equals(kind)) {
              if (!table.groups.contains(value) || "global".equals(mode)) return;
              group = value;
              prefs.edit().putString("group", group).apply();
              rebuildRoutes();
            }
            if ("node".equals(kind)) {
              table.choose(controller, value);
              prefs.edit().putString("line:" + mode + ":" + group, value).apply();
            }
            controller.call("/connections", "DELETE", null);
            error = "";
            if (tunnel != null) {
              stage = "connecting";
              geoGeneration++;
              geo = new JSONObject();
              catalogState = catalogRegion = "";
              publish();
              try {
                controller.verifyOutbound(table.selected, origin, television());
              } catch (Controller.OutboundUnavailable unavailable) {
                try {
                  if (!television()) throw unavailable;
                  retryNodeDns(CoreProfile.uplinkDns(app), unavailable);
                } catch (Exception failed) {
                  stopCore();
                  endService();
                  restorePicker(failed instanceof Controller.OutboundUnavailable
                      ? failed.getMessage() : "VPN 重新连接失败，请重试");
                }
                return;
              }
              stage = "connected";
              locate();
            }
            if (television()) measureLatency(false);
            publish();
          } catch (Exception e) {
            fail("线路切换失败，请重试");
          }
        });
  }

  private synchronized void forgetResume() {
    vpnGeneration++;
    if (prefs.contains("resumeOwner"))
      prefs.edit().remove("resumeOwner").remove("resumeOrigin").commit();
  }

  private synchronized void rememberSession(int generation) {
    if (generation == vpnGeneration && !key.isEmpty())
      prefs.edit().putString("resumeOwner", key).putString("resumeOrigin", origin).commit();
  }

  private boolean canResume() {
    String owner = prefs.getString("resumeOwner", "");
    long expires = prefs.getLong("entitlementUntil", 0);
    return !owner.isEmpty() && owner.equals(prefs.getString("owner", ""))
        && !Panel.origin(prefs.getString("resumeOrigin", "")).isEmpty()
        && (expires == 0 || expires > System.currentTimeMillis());
  }

  void attach(TunnelService s, int id, boolean restoring) {
    final int generation = vpnGeneration;
    worker.execute(() -> connectService(s, id, generation, restoring, 0));
  }

  private void connectService(TunnelService s, int id, int generation, boolean restoring, int attempt) {
    if (!s.isCurrentStart(id)) return;
    if (generation != vpnGeneration) {
      main.post(() -> s.finishTunnel(id));
      return;
    }
    serviceStart = id;
    if (service == s && tunnel != null) return;
    service = s;
    wantedVpn = true;
    try {
      if (restoring || profile == null) {
        if (!canResume() || android.net.VpnService.prepare(app) != null) {
          endService();
          return;
        }
        if (profile == null) {
          profile = readCachedProfile();
          key = prefs.getString("resumeOwner", "");
          origin = prefs.getString("resumeOrigin", "");
          mode = prefs.getString("mode", "rule");
          group = prefs.getString("group", "");
        }
      }
      tunnel = s.establishTunnel();
      if (tunnel == null) throw new IOException("VPN 未获授权");
      start(true);
      rememberSession(generation);
    } catch (Exception e) {
      stopCore();
      // Only system restorations retry. Drop the failed TUN while waiting for an uplink.
      if (restoring && profile != null && attempt < 2 && generation == vpnGeneration
          && canResume() && android.net.VpnService.prepare(app) == null) {
        releaseTunnel();
        stage = "connecting";
        publish();
        worker.schedule(() -> connectService(s, id, generation, true, attempt + 1),
            attempt == 0 ? 3 : 12, TimeUnit.SECONDS);
        return;
      }
      endService();
      String reason = e instanceof Controller.OutboundUnavailable ? e.getMessage() : "VPN 启动失败，已断开，请重试";
      restorePicker(reason);
    }
  }

  private void restorePicker(String reason) {
    try {
      if (profile != null) start(false);
      else stage = "error";
    } catch (Exception failed) {
      stopCore();
      stage = "error";
    }
    fail(reason);
  }

  private void releaseTunnel() {
    if (service != null) service.stopProtecting();
    if (tunnel != null)
      try {
        tunnel.close();
      } catch (IOException ignored) {
      }
    tunnel = null;
  }

  void endService() {
    forgetResume();
    wantedVpn = false;
    lastCoreRecovery = 0;
    releaseTunnel();
    TunnelService old = service;
    int id = serviceStart;
    service = null;
    if (old != null) main.post(() -> old.finishTunnel(id));
  }

  void disconnect() {
    forgetResume();
    worker.execute(this::disconnectOnWorker);
  }

  private void disconnectOnWorker() {
    stopCore();
    endService();
    try {
      if (profile != null) start(false);
      else {
        stage = "idle";
        publish();
      }
    } catch (Exception e) {
      stage = "error";
      fail("连接已关闭，请刷新线路");
    }
  }

  void serviceLost(TunnelService s) {
    worker.execute(() -> {
      if (service == s) disconnectOnWorker();
    });
  }

  void latency() {
    worker.execute(() -> measureLatency(true));
  }

  private void cancelLatency() {
    latencyGeneration++;
    checking = false;
    latencyTotal = latencyDone = 0;
    latencyScope = Collections.emptySet();
  }

  // A bounded set of workers leaves route verification, geolocation and the UI independent.
  // Only the TV calls this automatically. Results survive reconnects to the same catalogue.
  private void measureLatency(boolean manual) {
    final Controller api = controller;
    if (api == null || table == null || table.paths.isEmpty()) return;
    Set<String> scope = new LinkedHashSet<>(table.paths.keySet());
    if (checking && scope.equals(latencyScope)) return;
    if (checking) cancelLatency();
    final List<String> pending = new ArrayList<>();
    for (String name : scope)
      if (manual || !delays.has(name)) pending.add(name);
    if (pending.isEmpty()) return;
    if (pending.remove(table.selected)) pending.add(0, table.selected);
    if (manual) for (String name : pending) delays.remove(name);
    final int generation = ++latencyGeneration;
    final java.util.concurrent.atomic.AtomicInteger index = new java.util.concurrent.atomic.AtomicInteger();
    latencyScope = scope;
    latencyTotal = pending.size();
    latencyDone = 0;
    checking = true;
    publish();
    for (int lane = 0; lane < Math.min(3, pending.size()); lane++)
      probes.execute(() -> {
        int i;
        while (latencyGeneration == generation && (i = index.getAndIncrement()) < pending.size()) {
          final String node = pending.get(i);
          int value = -1;
          try { value = api.delay(node); } catch (Exception unavailable) { /* both samples failed */ }
          final int measured = value;
          worker.execute(() -> {
            if (controller != api || latencyGeneration != generation) return;
            try { delays.put(node, measured); } catch (JSONException ignored) {}
            checking = ++latencyDone < latencyTotal;
            publish();
          });
        }
      });
  }

  void watchTraffic(Controller api) {
    new Thread(
            () -> {
              while (controller == api) {
                HttpURLConnection c = null;
                try {
                  c = api.open("/traffic");
                  try (BufferedReader in =
                      new BufferedReader(new InputStreamReader(c.getInputStream()))) {
                    String line;
                    while (controller == api && (line = in.readLine()) != null) {
                      JSONObject s = new JSONObject(line);
                      if (controller == api)
                        rates = new Rates(api, s.getLong("up"), s.getLong("down"));
                    }
                  }
                } catch (Exception ignored) {
                  SystemClock.sleep(500);
                } finally {
                  if (c != null) c.disconnect();
                }
              }
            },
            "mihomo-traffic")
        .start();
  }

  void locate() {
    final Controller api = controller;
    final int generation = ++geoGeneration;
    geo = new JSONObject();
    catalogState = catalogRegion = "";
    if (api == null || tunnel == null || table == null || !"connected".equals(stage)) return;
    final boolean tv = television();
    final String node = table.selected;
    if (tv) catalogState = "checking";
    publish();
    io.execute(() -> {
      JSONObject result;
      if (tv) {
        try { result = api.diagnostic("exit", node, 17500); }
        catch (Exception unavailable) {
          result = new JSONObject();
          try { result.put("unavailable", true); } catch (JSONException ignored) {}
        }
      } else result = ExitLocation.lookup(api);
      final JSONObject found = result;
      worker.execute(() -> {
        if (api != controller || generation != geoGeneration) return;
        geo = found;
        publish();
      });
    });
    if (tv) io.execute(() -> {
      JSONObject result;
      try { result = api.diagnostic("catalog", node, 21000); }
      catch (Exception unavailable) { result = new JSONObject(); }
      final String state = result.optString("state", "unknown"), region = result.optString("region");
      worker.execute(() -> {
        if (api != controller || generation != geoGeneration) return;
        catalogState = state;
        catalogRegion = region;
        publish();
      });
    });
  }
}
