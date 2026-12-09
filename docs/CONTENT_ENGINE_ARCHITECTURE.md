# Instinct Content Engine — Architecture & Integration Plan

**Status:** Proposed architecture baseline  
**Scope:** All content formats and channels  
**Host system:** Instinct (app.instinct.com)  
**Existing memory platform:** Supabase project `-TeN`  
**Change policy:** Additive, incremental, review-before-deploy

## 1. Executive decision

Build the Content Engine as a modular production capability on top of the existing Instinct company environment and TeN memory system. Do not create a parallel company database, agent hierarchy, credential vault, or duplicate HQ.

The engine owns content-production orchestration and records. Instinct remains the management/decision layer. Existing specialist repositories remain execution adapters where they already provide useful capabilities.

The first delivery is a thin, auditable vertical slice—not a wholesale migration:
1. Register a content project and one content item.
2. Create and track a production job.
3. Run one existing production adapter.
4. store output references and QA evidence.
5. Record outcome/learning in TeN.
6. Expose status to the existing HQ surface only after the integration contract is verified.

## 2. Verified existing assets and constraints

The following were identified during the initial repository/database review. These are starting facts, not proof that all production paths are currently healthy.

- Supabase project `-TeN` exists and is reachable; PostgreSQL 17 is reported.
- Existing `memory` schema includes `facts`, `relations`, `events`, and `agent_tokens`.
- Existing Edge Function `memory-gateway` is ACTIVE (reported version 2).
- Existing memory operations include `remember`, `recall`, `relate`, `verify`, `reflect`, and `supersede`.
- Existing repositories include:
  - `elaswany-hq`: HQ interface.
  - `tare-bot`: existing content/video publishing workflows.
  - `lipsic`: talking-avatar/video production service.
  - `nimation-director-agent`: animation planning/prototype capability.
  - `elaswany-pages-connector`: Facebook Pages MCP connector, currently read-oriented.
- The HQ repository references external Render services for issue/message workflows. Their source repositories and API contracts have not yet been verified.
- The Instinct credential vault is the declared source of credentials. No public, verified contract was found proving that arbitrary external services can read or exchange vault credentials. Never assume direct vault access.
- A Supabase audit flagged `public.rls_auto_enable()` as SECURITY DEFINER with EXECUTE available to `anon` and `authenticated`; inspect the function body and intended caller before changing grants.
- Existing memory gateway security, rate limiting, input limits, and role boundaries require a focused review before production expansion.
- Migration history was not sufficient to reconstruct the live schema. Capture a schema baseline before any DDL.

## 3. Responsibility boundaries

### Instinct
- Company management, priorities, agent assignment, and approvals.
- Source of truth for agent identity and organizational authority.
- Native connector and credential-vault interactions where officially supported.

### Content Engine
- Content briefs, production state machine, routing, retries, idempotency, QA evidence, publishing handoff, and performance feedback.
- Provider-neutral interfaces; it must not hard-code one vendor into an agent's business logic.

### TeN
- Shared memory, verified facts, relationships, append-only events, and cross-agent learning.
- Content records may reference TeN memory records but must not duplicate the memory engine.

### Existing specialist repositories
- Continue to perform their specialist function behind stable adapters.
- No forced repository consolidation in the first phase.

## 4. Target logical architecture

```text
Instinct management / approvals
            |
            v
Content Engine orchestration API
            |
     +------+-------+----------------+
     |              |                |
 Content domain  Job/state       Provider adapters
     |           coordinator        |
     |              |          +-----+---------------------+
     |              |          |     |       |       |     |
     v              v          v     v       v       v     v
 TeN memory     event log    Adobe Gemini Fish  YouTube Meta ...
     |                         |     |       |       |     |
     +-------------------------+-----+-------+-------+-----+
                              |
                        output references
                              |
                         QA / approval
                              |
                         distribution
                              |
                         analytics
                              |
                      TeN lessons/events
```

The diagram is logical. It does not imply that Instinct currently exposes an external orchestration API or vault API. Those capabilities must be verified before choosing the transport.

## 5. Domain model (additive)

Recommended schemas in the existing TeN project:

### `content`
- `projects`: channel/brand/workspace, owner department, configuration, status.
- `items`: one canonical content item/episode/campaign unit, unique project-scoped key.
- `briefs`: audience, objective, format, language/locale, constraints, source references.
- `versions`: immutable script/copy/storyboard revisions and parent revision.
- `assets`: metadata and references to Drive/Supabase Storage/external media; do not store large media blobs in relational rows.
- `production_jobs`: job type, state, attempt, idempotency key, timestamps, failure code.
- `qa_reports`: checks, evidence, verdict, reviewer, policy version.
- `publication_records`: platform/account reference, remote post/video ID, URL, state, timestamps.
- `approvals`: requested action, approver, decision, audit metadata.

### `integrations`
- `providers`: provider name, capability, adapter version, health state.
- `connections`: non-secret connection metadata and external Instinct connector reference.
- `credential_refs`: opaque reference only; never credential material.
- `provider_jobs`: external request ID, correlation ID, status, retry metadata.
- `webhook_events`: provider event ID, signature verification status, received/processed timestamps.

### `analytics`
- `metric_snapshots`: platform metrics tied to publication and content item.
- `experiments`: hypothesis, variant, measurement window, result.
- `lessons`: evidence-linked learning; distinguish observation, inference, and verified fact.

Use UUID primary keys, UTC timestamps, explicit tenant/project scoping, foreign keys, and indexes for all foreign-key columns and common filters. Add RLS to every exposed table. Prefer private schemas and controlled RPC/Edge Function access.

## 6. Canonical job contract

All provider adapters must accept a common envelope:

```json
{
  "project_id": "uuid",
  "content_item_id": "uuid",
  "job_id": "uuid",
  "agent_id": "opaque-instinct-agent-reference",
  "capability": "script.generate",
  "provider_preference": ["gemini", "claude"],
  "input_ref": "opaque-input-reference",
  "idempotency_key": "project/item/job/attempt-key",
  "callback_ref": "opaque-callback-reference"
}
```

The adapter returns a normalized result:

```json
{
  "status": "succeeded",
  "provider": "provider-id",
  "external_request_id": "provider-request-id",
  "output_refs": ["storage://opaque-asset-id"],
  "usage": {
    "input_units": null,
    "output_units": null,
    "estimated_cost": null
  },
  "duration_ms": 0,
  "error": null
}
```

Never pass API keys, OAuth refresh tokens, passwords, or raw vault records inside job payloads. Resolve credentials only inside a trusted adapter/runtime using a supported connection mechanism.

## 7. Production state machine

Canonical states:

`DRAFT -> RESEARCH -> STRATEGY -> SCRIPT -> ASSETS -> EDIT -> QA -> APPROVAL -> READY_TO_PUBLISH -> PUBLISHED -> MEASURED`

Exceptional states: `BLOCKED`, `RETRY_WAIT`, `CANCELLED`, `FAILED`.

Rules:
- State changes are append-only events with actor, timestamp, reason, and correlation ID.
- A job is idempotent; duplicate dispatch must not create duplicate assets or posts.
- Retry only transient errors with bounded exponential backoff and jitter.
- Permanent errors require correction, not blind retries.
- QA failure returns the item to the appropriate production state with structured findings.
- Publishing requires QA PASS and the approval policy configured for that project/channel.
- A successful API response is not proof of public publication; persist and verify the remote platform ID/status.

## 8. Provider adapter strategy

Use capability-based adapters, not one adapter per agent.

Initial capability groups:
- Research: web/source retrieval, citation capture, fact-checking.
- Text: ideation, strategy, script, copy, localization.
- Image/design: image generation, editing, templates, stock search.
- Audio: TTS, voice generation, cleanup, transcription.
- Video: assembly, lip-sync, animation, rendering, transcoding.
- Distribution: upload, scheduling, metadata, comments where authorized.
- Analytics: metrics retrieval, attribution, experiment results.
- Communication: notifications and campaign email.

Candidate existing services include Adobe, Gemini, Claude, Muse, Pixabay, Fish Audio, YouTube, Meta platforms, TikTok, LinkedIn, Buffer, and email providers. Each candidate remains **unverified** until an authenticated test confirms its exact scopes, limits, and supported operations.

Fallback routing must consider capability compatibility, quality, latency, cost, quota, and policy—not simply provider availability.

## 9. Instinct Vault and identity boundary

Credential source is Instinct Vault, as specified by the owner.

Implementation rule:
1. Prefer a native Instinct connector invocation if the platform exposes a supported callable action.
2. Otherwise use an official OAuth/API integration configured through a secure deployment secret store with least privilege.
3. Store only opaque connection references and scopes in TeN.
4. Never export the Vault, scrape browser sessions, copy master passwords, or write secrets into GitHub, Notion, logs, or database rows.
5. If no supported bridge exists, mark that provider as not connected to the external gateway; do not simulate connectivity.

Agent identity must be established by trusted Instinct identity/claims or a scoped service credential. Do not accept arbitrary client-supplied agent IDs as authorization.

## 10. Security and reliability requirements

- Private schemas by default; RLS on all application tables.
- Least-privilege service roles; no client-facing service-role key.
- Review SECURITY DEFINER functions and EXECUTE grants.
- Validate request schema, payload size, provider allowlist, and project membership.
- Rate limits per agent, project, provider, and user.
- Signed webhook verification and replay protection.
- Secret redaction in structured logs.
- Correlation IDs across Instinct, gateway, provider, and TeN.
- Bounded retries, dead-letter handling, timeout budgets, and cancellation.
- Backups and a tested restore procedure before production DDL.
- Human approval for public publishing and other irreversible/high-impact actions until project policy explicitly allows automation.

## 11. Delivery plan

### Phase 0 — Baseline and safety
- Export schema-only snapshot and capture RLS, grants, functions, triggers, extensions, and indexes.
- Verify memory-gateway source and authentication contract.
- Review SECURITY DEFINER grants and agent-token lifecycle.
- Locate HQ Render service source and contracts.
- Verify Instinct connector invocation/credential bridge capability.
- No schema changes in this phase.

### Phase 1 — Minimal vertical slice
- Add content and integrations schemas using reviewed migrations.
- Add project, item, job, asset-reference, QA, and publication tables.
- Add a gateway endpoint for create-item, enqueue-job, get-status, and append-event.
- Use one low-risk text-generation provider and one existing production adapter.
- Store generated assets in existing Drive or Supabase Storage, with references in TeN.
- Add a QA PASS/FAIL gate and a human approval step.
- Deliver a status view through the existing HQ only after its backend contract is known.

### Phase 2 — Creative production
- Add Adobe/Gemini/Muse/Pixabay/Fish Audio adapters as verified capabilities.
- Integrate Lipsic and animation services through asynchronous jobs.
- Add asset lineage, versions, and reproducible render manifests.

### Phase 3 — Distribution and measurement
- Add platform-specific publishing adapters.
- Add idempotency, remote publication verification, and analytics ingestion.
- Start with one channel and expand only after successful end-to-end tests.

### Phase 4 — All services and optimization
- Add email, commerce, affiliate, and additional social providers.
- Add provider routing based on quality, latency, cost, and quota.
- Feed measured outcomes into TeN with evidence and confidence labels.

## 12. Acceptance criteria

The first production release is accepted only when:
- One content item can be created and traced end-to-end.
- All state transitions and provider calls are auditable.
- Duplicate job dispatch does not duplicate output.
- A provider can be swapped without changing agent business logic.
- QA failure blocks publishing.
- Publishing requires configured approval and is remotely verified.
- Secrets never appear in payloads, logs, or database content.
- TeN stores evidence-linked outcomes and lessons.
- Existing memory functions and agent workflows continue to pass regression tests.
- Rollback procedure is tested.

## 13. Explicit non-goals for the first release

- Replacing Instinct as the company manager.
- Replacing TeN or creating a parallel memory system.
- Rewriting tare-bot, lipsic, or existing specialist agents.
- Migrating every provider at once.
- Automatically publishing all content without approval.
- Assuming undocumented Instinct Vault/API/MCP capabilities.
- Deploying database migrations before schema baseline, backup, and review.

## 14. Immediate next engineering actions

1. Inspect the actual HQ Render service source and API contracts; keep the HQ UI as-is.
2. Capture a reproducible TeN schema/security baseline.
3. Resolve the SECURITY DEFINER function grant safely after reviewing its body and intended caller.
4. Verify the memory-gateway identity and permissions.
5. Prove one supported Instinct-to-gateway invocation path.
6. Implement the Phase 1 vertical slice in a dedicated backend location only after confirming whether an existing HQ backend can host it cleanly.

---
This document is a design baseline, not a claim that the gateway, schemas, provider connections, or production workflows have been deployed.
