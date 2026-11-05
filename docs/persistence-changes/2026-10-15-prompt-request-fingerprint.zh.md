---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-10-15-prompt-request-fingerprint

[English](2026-10-15-prompt-request-fingerprint.md) | 中文

## 概述

为非空和空 Session 提示词使用的持久化 user-rpc 与 retry-rpc 消息来源增加可选的调用方请求指纹 requestFingerprint。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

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
## 兼容性

此更改保持 Session format V4，无需迁移或回填。当前读取器保留来源中省略指纹的历史 user-rpc 与 retry-rpc 记录；此时 request ID 去重只接受同样省略指纹的重试。早于此确认的读取器接受可扩展的来源对象，在记录往返时保留未知 JSON 元数据，并在派生模型历史、回放 inbox 或 user-message 事件时忽略新字段。它们的重试准入只按 requestId 去重，因此不会检测指纹变化冲突；这只削弱新的准入检查，不影响记录可读性或回放。两种来源都保留已有判别字段和调用方元数据，不增加必填字段，也不改变 Session header 版本。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/api/session-controller/tests/commands-upload-file.host.spec.ts packages/api/session-controller/tests/empty-prompt.host.spec.ts packages/api/session-controller/tests/session-presets.host.spec.ts packages/api/session-controller/tests/commands-create-fork.host.spec.ts packages/api/session-controller/tests/continuation.host.spec.ts：5 个文件共 130 个测试通过，覆盖匹配、变化及有无指纹之间的冲突、旧 user-rpc 与 retry-rpc 记录、领取、取消与恢复后的身份恢复、并发准入、空 retry-rpc 持久化，以及现有 prompt-receipt 恢复检查点。pnpm run gen-cordis-catalog 通过所属生成器刷新 API 目录，无生成漂移。

<a id="dev-note"></a>
## 开发备注

无。
