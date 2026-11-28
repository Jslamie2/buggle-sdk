import http from "node:http";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";

// Set this to your hosted Bugle URL before publishing so apps need no config.
const DEFAULT_BUGLE_URL = "https://buggle.fly.dev";
const FLY_SOCKET = "/.fly/api";
const AUDIENCE = "bugle";

let cached = { value: "", expires: 0 };

/** Short-lived, Fly-signed identity token for this machine; "" when not on Fly. */
function flyIdentityToken() {
  if (cached.value && Date.now() < cached.expires) return Promise.resolve(cached.value);
  if (!existsSync(FLY_SOCKET)) return Promise.resolve("");
  return new Promise((resolve) => {
    const req = http.request(
      {
        socketPath: FLY_SOCKET,
        path: "/v1/tokens/oidc",
        method: "POST",
        headers: { "Content-Type": "application/json" },
        timeout: 2000,
      },
      (res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => {
          const value = body.trim().replace(/^"|"$/g, "");
          if (res.statusCode !== 200 || !value) return resolve("");
          cached = { value, expires: Date.now() + 8 * 60 * 1000 }; // tokens last 10 min
          resolve(value);
        });
      },
    );
    req.on("error", () => resolve(""));
    req.on("timeout", () => { req.destroy(); resolve(""); });
    req.end(JSON.stringify({ aud: AUDIENCE }));
  });
}

/** Express middleware that reports each completed response without delaying it. */
export function bugle(options = {}) {
  const baseUrl = (options.url ?? process.env.BUGLE_URL ?? DEFAULT_BUGLE_URL).replace(/\/$/, "");
  const appName = options.app ?? process.env.BUGLE_APP ?? process.env.FLY_APP_NAME ?? "unknown";
  const machine = options.machine ?? process.env.FLY_MACHINE_ID ?? "";
  const ingestionKey = options.ingestionKey ?? process.env.BUGLE_INGESTION_KEY ?? "";
  const fingerprintSecret = options.fingerprintSecret ?? process.env.BUGLE_FINGERPRINT_SECRET ?? "";
  const timeoutMs = options.timeoutMs ?? 2000;

  return (req, res, next) => {
    if (!baseUrl || !(ingestionKey || existsSync(FLY_SOCKET))) {
      next();
      return;
    }

    const started = performance.now();
    const requestId = randomUUID();
    let sent = false;
    const report = () => {
      if (sent) return;
      sent = true;
      const routePath = typeof req.route?.path === "string" ? req.route.path : "";
      let endpoint;
      let identity;
      let trafficType;
      try { endpoint = options.endpoint?.(req); } catch { /* reporting must not affect the app */ }
      try { identity = options.identity?.(req); } catch { /* reporting must not affect the app */ }
      try { trafficType = options.trafficType?.(req); } catch { /* reporting must not affect the app */ }
      endpoint ??= routePath ? `${req.baseUrl}${routePath}` : req.path;
      if (trafficType !== "browser" && trafficType !== "user") {
        trafficType = req.path.replace(/\/$/, "") === "/socket.io" ? "browser" : "";
      }
      let fingerprintScope = "request";
      let userFingerprint = createHash("sha256")
        .update(`request:${appName}:${requestId}`, "utf8")
        .digest("hex");
      if (identity != null && fingerprintSecret) {
        userFingerprint = createHmac("sha256", fingerprintSecret)
          .update(`${appName}:${identity}`, "utf8")
          .digest("hex");
        fingerprintScope = "user";
      }
      const event = {
        app: appName,
        machine,
        method: req.method,
        path: req.path,
        endpoint,
        request_id: requestId,
        user_fingerprint: userFingerprint,
        fingerprint_scope: fingerprintScope,
        traffic_type: trafficType,
        status: res.statusCode,
        duration_ms: Math.round(performance.now() - started),
      };
      const payload = JSON.stringify(event);
      void (async () => {
        const headers = { "Content-Type": "application/json" };
        if (ingestionKey) {
          headers["X-Buggle-Key"] = ingestionKey; // optional non-Fly fallback
        } else {
          const token = await flyIdentityToken();
          if (!token) return;
          headers.Authorization = `Bearer ${token}`;
        }
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
          await fetch(`${baseUrl}/api/hit`, { method: "POST", headers, body: payload, signal: controller.signal });
        } catch {
          // Reporting must never affect the application response.
        } finally {
          clearTimeout(timer);
        }
      })();
    };

    res.once("finish", report);
    res.once("close", report);
    next();
  };
}
