# Instinct ↔ Virtual HQ integration contract

## Goal

A click on a person in the HQ opens a private conversation with that person's existing Instinct agent. The HQ service is the only component allowed to hold GitHub and gateway credentials.

## Configure on the HQ service (Render)

Set these environment variables without committing them:

- `INSTINCT_GATEWAY_URL`: HTTPS ingress endpoint implemented by the Instinct runtime.
- `INSTINCT_GATEWAY_TOKEN`: bearer credential for HQ → Instinct.
- `INSTINCT_CALLBACK_KEY`: at least 32 random bytes; same value is configured on the Instinct side.
- `PUBLIC_SERVICE_URL`: `https://hq-issue-api.onrender.com` unless the service has another public URL.
- `INSTINCT_AGENT_MAP`: JSON map of HQ desk ID to the actual existing Instinct agent ID.

HQ desk IDs currently present in the building state:

`exec, hiring, audio, marwan, nour, bishoy, ashraf, decor, animator, gedo, waqeaa, sheikh, taqni, ayman, fbpage, tamer, flow, srt, hq, matrqe, salah, trends, commission, clients, chatgpt, gemini, claude`.

Only add IDs after confirming the corresponding agent exists in Instinct. A missing map entry means offline.

## HQ → Instinct

The HQ service POSTs the `instinct.hq.message.v1` envelope documented in `README.md`, with:

- the exact HQ employee ID and actual Instinct agent ID;
- employee display name and department;
- stable `message_id` and `Idempotency-Key`;
- GitHub issue number as the durable conversation reference;
- callback URL and callback field contract.

The gateway must authenticate the bearer token, resolve the exact agent ID, deliver the user's message into that agent's own conversation/context, and return either a synchronous reply or accept the task for callback.

## Instinct → HQ

For asynchronous completion, POST:

`POST https://hq-issue-api.onrender.com/api/agent/reply`

Headers:

`Content-Type: application/json`

`X-Instinct-Callback-Key: <INSTINCT_CALLBACK_KEY>`

Body:

```json
{
  "issue_number": 123,
  "employee_id": "taqni",
  "reply": "رد الموظف الفعلي..."
}
```

The HQ service checks the callback secret, confirms the GitHub issue title belongs to the supplied employee ID, and then adds the reply as a conversation comment. Duplicate identical callbacks are ignored.

## Connection status

The HQ page reads `GET /api/agents`. A desk is online only when all of these are true:

1. gateway URL is configured;
2. gateway bearer token is configured;
3. callback secret is configured;
4. that desk ID maps to a non-empty real Instinct agent ID.

This prevents a fake online indicator. It does not prove the upstream agent is currently healthy; a future health-check endpoint can extend the contract.

## Security and operational notes

- Never expose `GITHUB_TOKEN`, `INSTINCT_GATEWAY_TOKEN`, `INSTINCT_CALLBACK_KEY`, or `HQ_KEY` to browser JavaScript.
- The gateway must not accept a free-form agent ID supplied by the browser; HQ resolves it from server-side `INSTINCT_AGENT_MAP`.
- The gateway should deduplicate `message_id` to avoid running the same command twice.
- The gateway should send the employee's real status and task evidence in its reply; it must not invent progress.
- Keep the issue number and employee ID in the callback. The HQ service rejects a reply targeting another employee's issue.
- The service currently uses GitHub Issues as the durable chat transcript. Replace this store only as a separate migration.
