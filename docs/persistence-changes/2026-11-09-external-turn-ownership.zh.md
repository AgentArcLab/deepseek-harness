---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-11-09-external-turn-ownership

[English](2026-11-09-external-turn-ownership.md) | 中文

## 概述

记录外部所有轮次的引擎与序列化准入信息。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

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
## 兼容性

V4 头部与既有事件 schema 保持不变。较早读取方会在解释或修复前拒绝必需的 turn/owner 事件，从而保留原记录。支持所有权的读取方为对应引擎保留未关闭的所有者轮次；普通轮次继续使用既有恢复规则，无需 SQLite 物理 schema 迁移。

<a id="verification"></a>
## 验证

Agent loop 与 Session 恢复测试已在 JSONL 和 SQLite 上通过。构建后的 Loader 测试在 prepare 与 owner 两个边界执行真实 SIGKILL：无所有者尾部按普通中断修复，有所有者尾部保留原准入并恢复同一轮次。独立 SQLite 测试直接查询 turn/start、turn/owner 与 turn/end 物理事件行，验证冷恢复，并确认 PRAGMA user_version 仍为 3。持久化生成器仅为新的逻辑事件根记录同版本确认。

<a id="dev-note"></a>
## 开发备注

无。
