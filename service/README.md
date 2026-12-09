# HQ issue bridge

Small HTTP service used by the HQ page (`index.html` in this repo) so the page can
open an issue in this repository and read staff replies without exposing any token
to the browser.

## Endpoints

| Method | Path | What it does |
| --- | --- | --- |
| GET | `/health` | Liveness check. No origin check. |
| POST | `/api/issue` | `{title, body}` -> creates an issue, returns `{number, url, state}` |
| GET | `/api/issue/:number` | Issue + comments, each comment flagged `staff: true/false` |
| GET | `/api/issues` | 30 most recent issues with comment counts |
| POST | `/api/issue/:number/comment` | `{body}` -> adds a comment to an issue |

## Environment (set on the host, never in this repo)

| Variable | Meaning |
| --- | --- |
| `GITHUB_TOKEN` | Fine-grained token, Issues read/write on this repository only. |
| `GITHUB_REPO` | Default `ahmedelaswany774-maker/elaswany-hq`. |
| `ALLOWED_ORIGINS` | Comma separated list; default `https://hq.elaswanystudios.dpdns.org,https://ahmedelaswany774-maker.github.io`. |
| `MAX_BODY_CHARS` | Default 4000. Longer bodies get `413`. |
| `RATE_LIMIT_MAX` / `RATE_LIMIT_WINDOW_MS` | Default 12 requests per 60s per IP. |

Every `/api/*` request must carry an allowed `Origin` header, otherwise `403`.
