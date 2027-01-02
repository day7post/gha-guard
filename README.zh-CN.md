# gha-guard

[English](./README.md)

零配置、极速的 GitHub Actions 静态分析器、供应链安全审计器、`workflow_dispatch` 输入校验器与本地 DAG / Matrix 模拟器。

单文件分析耗时 **< 0.5 ms**，在推送前于本地拦截常见 CI 踩坑，彻底告别“push-and-pray”式反复提交试错。

## 核心能力

- **本地捕获隐蔽表达式与上下文错误**：
  - 可复用工作流中引用 `env.` 上下文（`actions/runner#2372`）
  - 在 `if:` 条件中误用 `secrets.`
  - 未声明的 `needs.<job>` 引用或 Job 循环依赖
  - 未闭合或空 `${{ ... }}` 表达式（支持字符串字面量感知扫描）
- **CI 供应链安全审计**：
  - `run:` 块中直接拼接不受信任 `github.event.*` 的脚本注入风险（`GHA006`）
  - 第三方 Action 未使用 40 位 Commit SHA Pinning（`GHA007`）
  - `pull_request_target` 检出 PR 分支代码风险（`GHA008`）
  - 缺失最小权限声明或使用 `permissions: write-all`（`GHA009`）
- **`workflow_dispatch` 模式校验与本地 DAG/Matrix 模拟（`--simulate`）**：输出 SARIF v2.1.0 与 JSON 报告。

## 快速开始

```bash
npm ci
npm test
node dist/cli.js --simulate --strict
```

## 开源协议

[MIT](LICENSE)
