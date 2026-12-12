package com.bluelayer.account;

import android.util.Base64;
import java.io.*;
import java.net.*;
import java.util.Locale;
import javax.net.ssl.*;
import org.json.*;

/** Fetch IP details via the active mixed proxy so the map describes the routed egress. */
final class ExitLocation {
  private static String line(InputStream in) throws IOException {
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    for (int i = 0; i < 8192; i++) {
      int b = in.read();
      if (b == -1 || b == 10) return out.toString("US-ASCII").trim();
      out.write(b);
    }
    throw new IOException();
  }

  private static JSONObject fetch(Controller c, String host, String path) throws Exception {
    try (Socket sock = new Socket()) {
      sock.connect(new InetSocketAddress("127.0.0.1", c.mixed), 3000);
      sock.setSoTimeout(8500);
      String auth = Base64.encodeToString(("app:" + c.secret).getBytes("UTF-8"), Base64.NO_WRAP);
      sock.getOutputStream()
          .write(
              ("CONNECT "
                      + host
                      + ":443 HTTP/1.1\r\nHost: "
                      + host
                      + ":443\r\nProxy-Authorization: Basic "
                      + auth
                      + "\r\n\r\n")
                  .getBytes("US-ASCII"));
      InputStream raw = sock.getInputStream();
      if (!line(raw).contains(" 200 ")) throw new IOException();
      while (!line(raw).isEmpty()) {}
      SSLSocketFactory factory = (SSLSocketFactory) SSLSocketFactory.getDefault();
      try (SSLSocket tls = (SSLSocket) factory.createSocket(sock, host, 443, true)) {
        SSLParameters params = tls.getSSLParameters();
        params.setEndpointIdentificationAlgorithm("HTTPS");
        tls.setSSLParameters(params);
        tls.startHandshake();
        tls.getOutputStream()
            .write(
                ("GET "
                        + path
                        + " HTTP/1.0\r\nHost: "
                        + host
                        + "\r\n"
                        + "User-Agent: Bluelayer/0.2\r\n"
                        + "Accept: application/json\r\n"
                        + "Connection: close\r\n\r\n")
                    .getBytes("US-ASCII"));
        InputStream in = tls.getInputStream();
        if (!line(in).contains(" 200 ")) throw new IOException();
        boolean chunked = false;
        String h;
        while (!(h = line(in)).isEmpty())
          if (h.toLowerCase(Locale.ROOT).contains("transfer-encoding: chunked")) chunked = true;
        if (!chunked) return new JSONObject(new String(CoreProfile.read(in, 65536), "UTF-8"));
        ByteArrayOutputStream data = new ByteArrayOutputStream();
        DataInputStream d = new DataInputStream(in);
        while (true) {
          int n = Integer.parseInt(line(d).split(";")[0], 16);
          if (n == 0) break;
          if (n < 0 || n + data.size() > 65536) throw new IOException();
          byte[] b = new byte[n];
          d.readFully(b);
          data.write(b);
          line(d);
        }
        return new JSONObject(data.toString("UTF-8"));
      }
    }
  }

  static JSONObject lookup(Controller c) {
    for (String host : new String[] {"ipwho.is", "ipinfo.io", "api.ipify.org"})
      try {
        JSONObject j =
            fetch(
                c,
                host,
                host.equals("ipwho.is")
                    ? "/"
                    : host.equals("ipinfo.io") ? "/json" : "/?format=json");
        String ip = j.optString("ip");
        if (!ip.matches("[0-9A-Fa-f:.]{3,45}")) continue;
        JSONObject out =
            new JSONObject()
                .put("ip", ip)
                .put("country", j.optString("country"))
                .put("city", j.optString("city"))
                .put("code", j.optString("country_code", j.optString("country")));
        if (j.has("latitude"))
          out.put("lat", j.getDouble("latitude")).put("lon", j.getDouble("longitude"));
        else if (j.has("loc")) {
          String[] xy = j.getString("loc").split(",");
          out.put("lat", Double.parseDouble(xy[0])).put("lon", Double.parseDouble(xy[1]));
        }
        return out;
      } catch (Exception ignored) {
      }
    JSONObject missed = new JSONObject();
    try {
      missed.put("unavailable", true);
    } catch (Exception ignored) {
    }
    return missed;
  }
}
