package com.bluelayer.account;

import java.io.IOException;
import java.util.*;
import org.json.*;

/**
 * Expand nested selectors to concrete lines, keeping the selector path needed to activate each
 * line.
 */
final class RouteTable {
  final List<String> groups = new ArrayList<>();
  final LinkedHashMap<String, List<String[]>> paths = new LinkedHashMap<>();
  String group, selected;
  private JSONObject all;

  RouteTable(
      JSONObject proxies, JSONObject profile, String mode, String requestedGroup, String wanted)
      throws Exception {
    all = proxies;
    JSONArray gs = profile.optJSONArray("proxy-groups");
    if (gs != null)
      for (int i = 0; i < gs.length(); i++) {
        String g = gs.getJSONObject(i).optString("name");
        if (selector(g)) groups.add(g);
      }
    if ("global".equals(mode)) group = "GLOBAL";
    else if (groups.contains(requestedGroup)) group = requestedGroup;
    else {
      group = groups.isEmpty() ? "GLOBAL" : groups.get(0);
      for (String g : groups)
        if (g.contains("国外流量")) {
          group = g;
          break;
        }
    }
    walk(group, new HashSet<String>(), new ArrayList<String[]>());
    String now = group;
    HashSet<String> seen = new HashSet<>();
    while (seen.add(now) && all.optJSONObject(now) != null && all.optJSONObject(now).has("now"))
      now = all.getJSONObject(now).optString("now");
    selected =
        paths.containsKey(wanted)
            ? wanted
            : paths.containsKey(now)
                ? now
                : paths.isEmpty() ? "" : paths.keySet().iterator().next();
  }

  private boolean selector(String n) {
    JSONObject o = all.optJSONObject(n);
    return o != null && "Selector".equalsIgnoreCase(o.optString("type"));
  }

  private void walk(String name, Set<String> visited, List<String[]> path) throws Exception {
    if (visited.size() > 24 || !visited.add(name)) return;
    JSONObject obj = all.optJSONObject(name);
    if (obj == null) return;
    JSONArray kids = obj.optJSONArray("all");
    if (kids == null) {
      String type = obj.optString("type").toLowerCase(Locale.ROOT);
      if (!Arrays.asList(
                  "direct", "compatible", "reject", "rejectdrop", "pass", "dns", "reject-drop")
              .contains(type)
          && !paths.containsKey(name)) paths.put(name, path);
      return;
    }
    // Automatic provider groups decide their own member. Expose the group as one selectable line.
    if (!selector(name)) {
      if (!paths.containsKey(name)) paths.put(name, path);
      return;
    }
    // Prefer a direct selector edge over an indirect one (especially for GLOBAL).
    List<String> ordered = new ArrayList<>();
    for (int i = 0; i < kids.length(); i++) ordered.add(kids.getString(i));
    Collections.sort(ordered, (a, b) -> Boolean.compare(selector(a), selector(b)));
    for (String k : ordered) {
      List<String[]> next = new ArrayList<>(path);
      next.add(new String[] {name, k});
      walk(k, new HashSet<>(visited), next);
    }
  }

  void choose(Controller api, String node) throws Exception {
    List<String[]> path = paths.get(node);
    if (path == null) throw new IOException("所选线路已失效");
    for (int i = path.size() - 1; i >= 0; i--) api.select(path.get(i)[0], path.get(i)[1]);
    selected = node;
  }
}
