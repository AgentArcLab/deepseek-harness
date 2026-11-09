---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-11-09-external-turn-ownership

English | [中文](2026-11-09-external-turn-ownership.zh.md)

## Summary

Records the engine and serialized admission for an externally owned turn.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-11-09-external-turn-ownership
baseline: false
changes:
  - root: "event:turn/owner"
    previous: null
    after: "6c18d530ae7cba12956444baaa0ba50a2ab08d9d69dd38725415eeee7bb19472"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

The V4 header and existing event schemas are unchanged. An older reader refuses the required turn/owner event before interpretation or repair, preserving the original records. A reader supporting ownership preserves an unclosed owned turn for its engine. Ordinary turns retain their existing recovery rules, and no SQLite physical schema migration is required.

<a id="verification"></a>
## Verification

Focused agent-loop and Session recovery suites passed with JSONL and SQLite. Built Loader tests used real SIGKILL at both prepare and owner boundaries: the unowned tail received ordinary interrupted repair, while the owned tail preserved its exact admission and resumed the original turn. A separate SQLite test queried the physical turn/start, turn/owner, and turn/end event rows, verified cold resume, and confirmed PRAGMA user_version remains 3. The persistence generator records only the new logical event root with a same-version acknowledgment.

<a id="dev-note"></a>
## Dev Note

None.
