# dsh-dsb-balance

DeepSeek API 实时余额显示插件（DeepSeek Harness 扩展包）：右下角悬浮胶囊与详情面板，每 30 秒自动刷新，并基于余额变化估算过去 24 小时的用量。

## 功能

- **悬浮胶囊**：始终可见的余额状态胶囊（右下角），显示当前余额；未设置 Key 或查询出错时显示对应状态
- **详情面板**：点击胶囊展开，显示各币种余额、过去 24 小时估算用量、服务可用状态、上次更新时间，可立即刷新或更换 Key
- **Key 管理**：首次使用时在面板内输入 DeepSeek API Key，持久保存并同步写入 `.env`（`DEEPSEEK_API_KEY`），下次启动自动加载
- **用量估算**：基于余额采样的滚动记录估算过去 24 小时消耗，自动修正充值（topped-up）与赠送额度（granted）变化

## 依赖

本插件是 DeepSeek Harness 的扩展包，必须在 Harness monorepo 工作区内构建和运行，依赖以下内部包：

- `@deepseek-ai/dsh-client-runtime`（客户端运行时）
- `@deepseek-ai/dsh-client-ui-slots`（UI 插槽注册）
- `@deepseek-ai/dsh-client-ui-layout`（布局类型）
- `@deepseek-ai/dsh-host-webserver`（同源 HTTP 路由）
- `@deepseek-ai/dsh-subprocess`（curl 子进程）
- `@deepseek-ai/cordis`

## 安装与使用

1. 将本目录复制到 DeepSeek Harness 工作区的 `packages/extensions/dsb-balance`
2. 在仓库根目录执行 `pnpm install`
3. 构建浏览器端产物：`pnpm --filter @deepseek-ai/dsh-dsb-balance bundle`
4. 在应用的 `cordis.yml` 中启用插件（node 端注册 `@deepseek-ai/dsh-dsb-balance`，web 端注册其 `./client` 入口）
5. 启动应用，点击右下角悬浮胶囊，输入 API Key（首次使用）

## 配置

`apply(ctx, config)` 支持以下可选配置项：

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `envFile` | `D:\dsh\deepseek-harness\.env`（代码内默认值，建议显式配置） | 写入/读取 `DEEPSEEK_API_KEY` 的 `.env` 文件路径 |
| `keyFile` | `$DSH_HOME/dsh-dsb-balance-key.json`（`DSH_HOME` 未设置时用进程工作目录） | API Key 的持久存储路径 |

Key 优先级：`.env` 中的值优先；其次为持久化的 key 文件。UI 中保存或清除 Key 会同步更新两者。

## 工作原理

- **node 端**（`src/index.ts`）：通过 `webServer` 注册同源路由 `/dsh-dsb-balance/balance`（GET）与 `/dsh-dsb-balance/key`（POST）；通过 `subprocess` 服务以 curl 请求 `https://api.deepseek.com/user/balance`
- **浏览器端**（`src/client/index.tsx`）：通过 `slots` 向 `shell.overlay` 注入悬浮胶囊与详情面板，共享一个 30 秒轮询的 store

## 许可

MIT