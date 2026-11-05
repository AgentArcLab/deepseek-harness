---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-10-15-prompt-request-fingerprint

English | [中文](2026-10-15-prompt-request-fingerprint.zh.md)

## Summary

Adds an optional caller-computed requestFingerprint to the persisted user-rpc and retry-rpc message sources used by nonempty and empty Session prompts.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-10-15-prompt-request-fingerprint
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-24-todo-reminder-source"
    after: "456045ddbe45b04b38f5a509e4b2328f224e91047474ef1abef43b68ea50c8ce"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-24-todo-reminder-source"
    after: "91b6a495d61f9e9a63fb301f7623c7e435a37353c2ec9ae37188d14780f80867"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-24-todo-reminder-source"
    after: "58b1bba629cce29a5dce9c32844ed0f8969b3af0db7b2fd2b8be1f218af7237f"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-24-todo-reminder-source"
    after: "85b4b0e91c711befde7dbc20d6f83ab48f7cbd04e9e7ef6a7c161928da6de909"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

This remains Session format V4 and requires no migration or backfill. Current readers preserve historical user-rpc and retry-rpc records whose sources omit the fingerprint; request-ID dedupe then matches only retries that also omit it. Readers predating this acknowledgment accept the extensible source objects, preserve unknown JSON metadata when records round-trip, and derive model history and replay inbox or user-message events without reading the new key. Their retry admission deduplicates by requestId alone, so they do not detect changed-fingerprint conflicts; this weakens only the new admission check, not record readability or replay. Both source kinds retain their existing discriminators and caller metadata, and no required field or Session header version changes.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/api/session-controller/tests/commands-upload-file.host.spec.ts packages/api/session-controller/tests/empty-prompt.host.spec.ts packages/api/session-controller/tests/session-presets.host.spec.ts packages/api/session-controller/tests/commands-create-fork.host.spec.ts packages/api/session-controller/tests/continuation.host.spec.ts: 130 tests passed across 5 files, covering matching, changed, and present-versus-absent fingerprints, legacy user-rpc and retry-rpc records, claimed, canceled and restored recovery, concurrent admission, empty retry-rpc persistence, and the existing prompt-receipt recovery checkpoints. pnpm run gen-cordis-catalog refreshed the owned API catalog without drift.

<a id="dev-note"></a>
## Dev Note

None.
