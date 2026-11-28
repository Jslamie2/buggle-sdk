# Bugle SDK

Request-reporting middleware for [Bugle](../bugle). Each completed request is
POSTed to `{BUGLE_URL}/api/hit`, authenticated by Fly machine identity (or the
optional `X-Buggle-Key` fallback for non-Fly testing). Reporting never blocks or
breaks the host app's response.

| Package | Path | Framework |
| --- | --- | --- |
| `bugle-sdk` (Python) | [python/](python) | any WSGI app (Flask, Django, ...) |
| `@bugle/express` (npm) | [typescript/](typescript) | Express |

On Fly there is nothing to configure. The SDK asks the machine's local Fly API
(`POST /v1/tokens/oidc` over `/.fly/api`, audience `bugle`) for a short-lived
signed identity token and sends it as `Authorization: Bearer <token>`. Bugle
verifies it and takes the org, app and machine from the token. Outside Fly it is
a no-op, unless the optional `BUGLE_INGESTION_KEY` fallback is set.

Each hit includes a unique `request_id`, an `endpoint` label, and a non-empty
fingerprint with a scope. A user-scoped fingerprint is HMAC-SHA256 of an
identity explicitly supplied by the host app and `BUGLE_FINGERPRINT_SECRET`;
otherwise the fingerprint is unique to that request. Raw user IDs, IP
addresses, and user-agent strings are not collected. See the Python package
README for Flask route-template and identity setup.

Polling requests can be labeled `traffic_type: "browser"` so they are separated
from user-triggered traffic. The Python SDK labels `/socket.io` automatically;
for custom polling routes, set `request.environ["bugle.traffic_type"]` in Flask.

Optional env: `BUGLE_URL` (overrides `DEFAULT_BUGLE_URL`, which you set before
publishing), `BUGLE_APP` (defaults to `FLY_APP_NAME`), `BUGLE_INGESTION_KEY`
(non-Fly testing only).

## Author

**Joe Georgeo Slamie** — M.S. in Artificial Intelligence student at Northeastern
University (Roux Institute); B.A. in Computer Science from Wartburg College
(Dec 2024), with minors in Mathematics and Data Analytics. A self-taught
programmer building intelligent systems and data-driven solutions, with a focus
on algorithm design, machine learning, scalable software architecture and
networking systems.

Website: <https://jgeeking.com/>

## Bundle and test locally

### Python

```sh
cd python
python3 -m venv .venv && . .venv/bin/activate
pip install build && python -m build          # -> dist/bugle_sdk-0.1.0-*.whl
pip install dist/*.whl                        # or: pip install -e .
```

In the app under test: `pip install /path/to/bugle-sdk/python` (editable:
`pip install -e /path/to/bugle-sdk/python`), then

```python
from bugle_sdk import BugleMiddleware
app.wsgi_app = BugleMiddleware(app.wsgi_app)   # Flask
```

### Express

```sh
cd typescript
npm pack                                       # -> bugle-express-0.1.0.tgz
```

In the app under test: `npm install /path/to/bugle-sdk/typescript/bugle-express-0.1.0.tgz`
(or `npm link`), then

```js
import { bugle } from "@bugle/express";
app.use(bugle());
```

### Point it at a local Bugle

Fly identity tokens only exist on Fly machines, so for local testing set
`BUGLE_URL=http://localhost:<port>`, `BUGLE_APP=<app name synced in Bugle>` and
`BUGLE_INGESTION_KEY=<same value as in Bugle's .env>` (the fallback path). To test
the real flow, deploy the app to Fly with only the middleware added.
Hit a route and check `GET /api/hits`.
