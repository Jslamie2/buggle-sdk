"""Small WSGI middleware that reports every request to a Bugle server."""
import http.client
import hashlib
import hmac
import json
import os
import socket
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from urllib.request import Request, urlopen

# Default Bugle URL so apps need no config. BUGLE_URL overrides it.
DEFAULT_BUGLE_URL = "https://buggle.fly.dev"
FLY_SOCKET = "/.fly/api"
AUDIENCE = "bugle"

_REPORTERS = ThreadPoolExecutor(max_workers=2, thread_name_prefix="bugle-beacon")
_token_lock = threading.Lock()
_token = {"value": "", "expires": 0.0}


class _FlySocket(http.client.HTTPConnection):
    """HTTP over the Fly machine's local Unix socket."""

    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(2)
        self.sock.connect(FLY_SOCKET)


def _fly_identity_token():
    """Short-lived, Fly-signed identity token for this machine (cached ~8 min).

    Returns "" when not running on a Fly machine.
    """
    with _token_lock:
        if _token["value"] and time.time() < _token["expires"]:
            return _token["value"]
        if not os.path.exists(FLY_SOCKET):
            return ""
        try:
            conn = _FlySocket("localhost", timeout=2)
            conn.request(
                "POST",
                "/v1/tokens/oidc",
                json.dumps({"aud": AUDIENCE}),
                {"Content-Type": "application/json"},
            )
            response = conn.getresponse()
            value = response.read().decode("utf-8").strip().strip('"')
            conn.close()
        except Exception:
            return ""
        if response.status != 200 or not value:
            return ""
        _token["value"] = value
        _token["expires"] = time.time() + 480  # Fly tokens last 10 minutes
        return value


def _send(url, event, ingestion_key):
    try:
        headers = {"Content-Type": "application/json"}
        if ingestion_key:  # optional fallback for non-Fly testing
            headers["X-Buggle-Key"] = ingestion_key
        else:
            token = _fly_identity_token()
            if not token:
                return
            headers["Authorization"] = f"Bearer {token}"
        request = Request(
            url,
            data=json.dumps(event, separators=(",", ":")).encode("utf-8"),
            headers=headers,
            method="POST",
        )
        with urlopen(request, timeout=2):
            pass
    except Exception:
        # Reporting must never affect the application response.
        pass


class BugleMiddleware:
    """Wrap a WSGI app to report all requests, without editing route handlers.

    On a Fly machine nothing needs configuring: the app, machine and org are proven
    by a Fly-signed identity token. BUGLE_URL overrides the default Bugle URL, and
    BUGLE_INGESTION_KEY is an optional shared-secret fallback for non-Fly testing.

    Apps can attach ``bugle.endpoint`` and ``bugle.identity`` to the WSGI environ.
    The endpoint should be a route template. If identity and
    BUGLE_FINGERPRINT_SECRET are provided, the identity is HMAC-pseudonymized;
    otherwise each request gets its own request-scoped fingerprint. Raw identity
    or device data is never included in the event. Apps can set
    ``bugle.traffic_type`` to ``"browser"`` for background polling or
    ``"user"`` for user-triggered requests. Socket.IO handshake/polling paths
    are labeled as browser traffic automatically.
    """

    def __init__(self, app, bugle_url=None, app_name=None, machine=None, ingestion_key=None):
        self.app = app
        self.url = (bugle_url or os.getenv("BUGLE_URL", "") or DEFAULT_BUGLE_URL).rstrip("/")
        self.app_name = app_name or os.getenv("BUGLE_APP") or os.getenv("FLY_APP_NAME", "unknown")
        self.machine = machine if machine is not None else os.getenv("FLY_MACHINE_ID", "")
        self.ingestion_key = ingestion_key or os.getenv("BUGLE_INGESTION_KEY", "")
        self.fingerprint_secret = os.getenv("BUGLE_FINGERPRINT_SECRET", "")

    def __call__(self, environ, start_response):
        if not self.url or not (self.ingestion_key or os.path.exists(FLY_SOCKET)):
            return self.app(environ, start_response)

        started = time.perf_counter()
        request_id = uuid.uuid4().hex
        status_code = 500

        def capture_status(status, headers, exc_info=None):
            nonlocal status_code
            try:
                status_code = int(status.split(" ", 1)[0])
            except (ValueError, IndexError):
                status_code = 500
            return start_response(status, headers, exc_info)

        try:
            response = self.app(environ, capture_status)
        except Exception:
            self._report(environ, status_code, started, request_id)
            raise

        def report_on_close():
            nonlocal reported
            if reported:
                return
            reported = True
            try:
                close = getattr(response, "close", None)
                if close:
                    close()
            finally:
                self._report(environ, status_code, started, request_id)

        class ResponseIterator:
            def __iter__(self):
                return iter(response)

            def close(self):
                report_on_close()

        reported = False
        return ResponseIterator()

    def _report(self, environ, status, started, request_id):
        path = environ.get("PATH_INFO", "")
        traffic_type = environ.get("bugle.traffic_type", "")
        if traffic_type not in ("browser", "user"):
            traffic_type = "browser" if path.rstrip("/") == "/socket.io" else ""
        identity = environ.get("bugle.identity")
        fingerprint_scope = "request"
        if identity and self.fingerprint_secret:
            fingerprint_input = f"{self.app_name}:{identity}".encode("utf-8")
            user_fingerprint = hmac.new(
                self.fingerprint_secret.encode("utf-8"),
                fingerprint_input,
                hashlib.sha256,
            ).hexdigest()
            fingerprint_scope = "user"
        else:
            user_fingerprint = hashlib.sha256(
                f"request:{self.app_name}:{request_id}".encode("utf-8")
            ).hexdigest()
        event = {
            "app": self.app_name,
            "machine": self.machine,
            "method": environ.get("REQUEST_METHOD", ""),
            "path": path,
            "endpoint": environ.get("bugle.endpoint") or path,
            "request_id": request_id,
            "user_fingerprint": user_fingerprint,
            "fingerprint_scope": fingerprint_scope,
            "traffic_type": traffic_type,
            "status": status,
            "duration_ms": round((time.perf_counter() - started) * 1000),
        }
        try:
            _REPORTERS.submit(_send, f"{self.url}/api/hit", event, self.ingestion_key)
        except RuntimeError:
            pass
