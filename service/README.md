# HQ issue bridge + Instinct employee routing

This service keeps GitHub credentials and Instinct credentials server-side. The HQ page never receives either secret.

## Existing HQ endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/health` | Liveness check |
| POST | `/api/redeem` | Exchange a one-time login link for a device session |
| POST | `/api/link-mint` | Mint a one-time login link (master key only) |
| GET | `/api/agents` | Return per-employee connection status; requires `X-HQ-KEY` |
| POST | `/api/agent/message` | Route a message to the mapped Instinct employee agent |
| POST | `/api/agent/reply` | Authenticated server-to-server callback for the employee's reply |
| POST | `/api/issue` | Legacy issue creation endpoint |
| GET | `/api/issue/:number` | Issue and comments |
| GET | `/api/issues` | Recent issues and counts |
| POST | `/api/issue/:number/comment` | Add a comment to an issue |

All browser `/api/*` requests require an allowed Origin and `X-HQ-KEY` (or a signed device session). The Instinct callback is server-to-server and instead requires `X-Instinct-Callback-Key`.

## Required Render environment

Existing variables:

- `GITHUB_TOKEN`: fine-grained token with Issues read/write on the data repository.
- `GITHUB_REPO`: defaults to `ahmedelaswany774-maker/elaswany-hq-data`.
- `HQ_KEY`: existing HQ master key.
- `ALLOWED_ORIGINS`: comma-separated allowed browser origins.

Instinct integration variables (all required before any employee appears connected):

- `INSTINCT_GATEWAY_URL`: HTTPS URL of the Instinct gateway's message-ingress endpoint.
- `INSTINCT_GATEWAY_TOKEN`: bearer token used by this service to authenticate to that gateway.
- `INSTINCT_CALLBACK_KEY`: long random shared secret. Configure the same value in the Instinct gateway so it can call back.
- `INSTINCT_AGENT_MAP`: JSON object mapping each HQ employee ID to that employee's real Instinct agent ID. Example: `{"taqni":"REAL_INSTINCT_AGENT_ID","exec":"REAL_EXEC_AGENT_ID"}`. Do not put display names or guessed IDs here.
- `PUBLIC_SERVICE_URL`: public base URL of this service; defaults to `https://hq-issue-api.onrender.com`.

No credentials or real agent IDs belong in this repository. An employee is reported as offline unless the gateway URL, both secrets, and that employee's explicit mapping are all present.

## Instinct gateway request contract

The service sends one JSON POST to `INSTINCT_GATEWAY_URL` with:

```json
{
  "schema": "instinct.hq.message.v1",
  "event": "hq.employee.message",
  "message_id": "stable-client-message-id",
  "employee": {
    "id": "taqni",
    "name": "ناشر تقني",
    "department": "القنوات والنشر",
    "agent_id": "real-agent-id-from-instinct"
  },
  "conversation": {
    "provider": "github_issue",
    "issue_number": 123,
    "issue_url": "https://github.com/..."
  },
  "message": { "role": "user", "content": "..." },
  "callback": {
    "method": "POST",
    "url": "https://hq-issue-api.onrender.com/api/agent/reply",
    "auth_header": "X-Instinct-Callback-Key",
    "required_fields": ["issue_number", "employee_id", "reply"]
  }
}
```

The gateway must dispatch to `employee.agent_id`, not to one shared/default agent. It may respond synchronously with JSON `{"reply":"..."}` or accept the job and return any successful 2xx response; for asynchronous replies it must POST the callback URL with header `X-Instinct-Callback-Key: <shared-secret>` and JSON body `{"issue_number":123,"employee_id":"taqni","reply":"..." }`.

The callback validates that the issue belongs to the same employee before storing the reply. Repeated identical callbacks are idempotent. Message retries reuse the same `message_id` and GitHub issue; the gateway should also honor the `Idempotency-Key` header.

## Important boundary

This repository implements the HQ-side adapter and a documented gateway contract. It does **not** create or simulate Instinct agents. Until the actual Instinct gateway URL, token, callback secret, and real agent-ID map are configured on the service and the gateway implements this contract, employees correctly remain offline and messages are not falsely reported as delivered.
