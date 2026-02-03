# Jenkins MCP Server / WebUI 项目文档

本项目是一个面向 Jenkins 的 **MCP Server + Web 控制台**，用于在企业内部统一管理流水线、触发构建、查看日志，并为 LLM/Agent 提供高质量的 Jenkins 工具接口。

---

## 目录

1. [整体概览](#整体概览)
2. [架构与模块划分](#架构与模块划分)
3. [快速开始](#快速开始)
4. [配置说明](#配置说明)
5. [使用说明（Web UI）](#使用说明web-ui)
6. [HTTP API 与 MCP 工具](#http-api-与-mcp-工具)
7. [核心代码逻辑解析](#核心代码逻辑解析)
8. [扩展开发指南](#扩展开发指南)
9. [部署与运维](#部署与运维)
10. [安全与最佳实践](#安全与最佳实践)

---

## 整体概览

- **定位**：  
  - 为 Jenkins 提供一套「企业内部控制台」风格的 Web UI。  
  - 提供兼容 Model Context Protocol 的 MCP Server，供 LLM/Agent 调用 Jenkins 作业。

- **主要功能**：
  - Web 控制台：
    - Jenkins 实例概览、流水线总览、构建历史与日志。
    - 快速触发构建、实时查看构建日志（SSE）。
    - MCP 工具调试面板。
    - 操作审计与连接配置。
  - MCP Server：
    - 列出作业、触发构建、获取日志、搜索构建、重试失败构建等工具。
    - 支持插件机制扩展工具集。

- **技术栈**：
  - 后端：Node.js + TypeScript + Express。
  - MCP：`@modelcontextprotocol/sdk`（stdio + HTTP streamable + SSE）。
  - 前端：原生 HTML/CSS/JS（单页控制台，内置轻量设计系统）。
  - HTTP 客户端：Axios。

---

## 架构与模块划分

### 目录结构（关键文件）

- MCP 核心
  - [src/index.ts](file:///root/01-jenkins-mcp/src/index.ts)  
    MCP Server 启动入口（stdio）。
  - [src/mcp-server.ts](file:///root/01-jenkins-mcp/src/mcp-server.ts)  
    MCP 服务器实例、工具定义、插件加载、工具调用调度。

- Jenkins 集成
  - [src/jenkins-client.ts](file:///root/01-jenkins-mcp/src/jenkins-client.ts)  
    与 Jenkins 的所有 HTTP 交互逻辑：列作业、构建、日志、健康度、节点状态等。

- Web 控制台（HTTP 服务）
  - [src/web/server.ts](file:///root/01-jenkins-mcp/src/web/server.ts)  
    Express Web 服务：REST API、MCP HTTP 端点、SSE 日志流、健康与监控接口、静态资源。
  - [public/index.html](file:///root/01-jenkins-mcp/public/index.html)  
    单页 Web 控制台（UI + 交互逻辑），使用内联 CSS + JS。

- 辅助
  - [src/test-connection.ts](file:///root/01-jenkins-mcp/src/test-connection.ts)  
    简单的 Jenkins 连通性测试脚本。
  - [docker-compose.yml](file:///root/01-jenkins-mcp/docker-compose.yml)  
    生产部署示例（容器化）。

---

## 快速开始

### 1. 环境要求

- Node.js >= 18
- npm 或 pnpm
- 可访问的 Jenkins 实例（建议开启 API Token 认证）
- （可选）Docker / Docker Compose

### 2. 安装依赖

在项目根目录：

```bash
npm install
```

### 3. 配置环境变量

在项目根目录创建 `.env`（或者通过容器环境变量注入）：

```bash
JENKINS_URL=http://your-jenkins-host:8080
JENKINS_USERNAME=your-user
JENKINS_API_TOKEN=your-api-token

# 控制台 Web 端口（可选，默认 3000）
PORT=3000

# MCP 插件目录（可选）
JENKINS_MCP_PLUGIN_DIR=./plugins

# Web 配置接口访问密钥（可选，生产环境强烈建议设置）
JMCP_CONFIG_TOKEN=some-strong-random-string

# 限制 Web 界面同时发起的构建并发数量（可选，默认 10）
JMCP_MAX_CONCURRENT_BUILDS=10

# Web UI 认证开关与账号（可选）
JMCP_UI_AUTH_ENABLED=false
JMCP_UI_AUTH_USERNAME=admin
JMCP_UI_AUTH_PASSWORD=admin
JMCP_UI_AUTH_TTL_MINUTES=480
```

> `JenkinsClient` 会自动加载 `.env`，并在缺少凭据时打印友好警告。

### 4. 启动 MCP Server（stdio 模式）

用于 LLM/Agent 直接通过 STDIO 连接：

```bash
npm run dev
# 或
npm run build
npm start   # 等价于 node dist/index.js
```

### 5. 启动 Web 控制台

编译，再启动 Web Server：

```bash
npm run build
npm run serve   # 等价于 node dist/web/server.js
```

启动成功后访问：

- Web 控制台：`http://localhost:3000`（或 `PORT` 指定的端口）

### 6. 运行模式速查

| 目标 | 命令 | 说明 |
| --- | --- | --- |
| MCP stdio（开发） | `npm run dev` | 使用 tsx 直接启动 MCP Server |
| MCP stdio（生产） | `npm run build` + `npm start` | 运行编译后的 MCP Server |
| Web 控制台 | `npm run build` + `npm run serve` | 运行编译后的 Web Server |

### 7. 常用脚本说明

- `npm run build`：编译 TypeScript 到 `dist/`
- `npm run dev`：以 tsx 启动 MCP stdio
- `npm start`：运行 `dist/index.js`
- `npm run serve`：运行 `dist/web/server.js`
- `npm run test`：运行 Jenkins 连通性测试脚本
- `npm run type-check`：仅做类型检查，不生成产物

---

## 配置说明

所有配置最终由环境变量驱动：

### Jenkins 相关

- `JENKINS_URL`  
  Jenkins 根地址，例如：`http://jenkins.internal:8080`。

- `JENKINS_USERNAME` / `JENKINS_API_TOKEN`  
  Jenkins 用户名 + API Token，用于 HTTP Basic Auth。

### MCP 插件

- `JENKINS_MCP_PLUGIN_DIR`  
  MCP 插件目录，默认 `./plugins`。  
  目录下每个 `.js` / `.mjs` 文件都可以导出一个 MCP `tool` 和对应的 `handle` 函数。

### Web 控制台与安全

- `PORT`  
  Web 控制台绑定端口，默认 `3000`。

- `N8N_WEBHOOK_URL`  
  （可选）n8n Chat 的默认 Webhook 地址，例如：  
  `http://localhost:5678/webhook/<id>/chat`。  
  - 如果设置了该值，Web 控制台启动后会将其作为初始 n8n Webhook；  
  - 后续可以在「连接配置」视图中通过 UI 或 `/api/config` 接口覆盖。

- `JMCP_CONFIG_TOKEN`  
  用于保护配置和审计接口的密钥。如果设置了该值：

  - 访问以下接口必须带请求头：

    ```http
    X-Config-Token: <JMCP_CONFIG_TOKEN>
    ```

  - 受保护接口：
    - `GET /api/config`
    - `POST /api/config`
    - `GET /api/audit`

- `JMCP_MAX_CONCURRENT_BUILDS`  
  限制 `/api/build` 同时发起的构建请求数量。默认 10。超过时返回 HTTP 429。

- `JMCP_UI_AUTH_ENABLED`  
  是否启用 Web 控制台认证。`true/1` 开启，默认关闭。

- `JMCP_UI_AUTH_USERNAME` / `JMCP_UI_AUTH_PASSWORD`  
  Web 控制台登录的用户名和密码，默认 `admin/admin`。仅用于 UI 访问控制；MCP 端点不受影响。

- `JMCP_UI_AUTH_TTL_MINUTES`  
  Web 控制台登录会话有效期（分钟），默认 480。过期后需重新登录。

---

## 使用说明（Web UI）

入口：`http://<host>:<port>/`  
主文件：[public/index.html](file:///root/01-jenkins-mcp/public/index.html)

### UI 认证

- 当启用 `JMCP_UI_AUTH_ENABLED` 时，访问 Web 控制台需要登录，登录界面与控制台分离。
- 登录后服务端返回会话令牌，前端随请求携带；令牌会附加在日志流 URL 上以支持 `EventSource`。
- 会话超过 `JMCP_UI_AUTH_TTL_MINUTES` 后失效，需重新登录。
- 控制台左侧提供“退出登录”按钮。
- 受保护范围：`/api/*`、`/n8n/*`、`/mcp/log-stream`。静态页面可访问，但未登录时显示登录界面。
- 不受保护范围：MCP 相关端点 `/mcp`、`/messages`、`/sse`、`/stream`，遵循“仅 UI 认证、MCP 无需认证”的要求。

### 布局概览

- 左侧 Sidebar：导航 + 提示区
  - 工作台 / 概览
  - 流水线列表
  - 构建历史与日志
  - MCP 工具
  - 权限与审计
  - 连接配置
- 右侧 Main：根据不同视图展示对应内容。

### 1. 概览视图（控制台首页）

顶部包括：

- 顶部标题 + 全局搜索框（支持直接输入任务名，回车触发构建历史搜索）。
- **系统状态条**（新增企业级能力）：
  - Jenkins 状态（基于 `/api/health`）：
    - 运行正常 / 异常（绿色 / 红色 Pill）。
    - 当前连接的 Jenkins URL。
  - MCP 请求统计（基于 `/api/metrics`）：
    - totalRequests
    - totalErrors  
  - 每 30 秒自动刷新。

中间 **统计卡片**（基于 `/api/jenkins/stats`）：

- 在线流水线数（pipelines）
- 今日构建次数（todayBuilds）
- 今日失败任务数（failingJobs）
- 已接入 MCP 工具数（mcpTools）

底部文字显示「统计生成时间」。

右侧信息全部从后端缓存（stats cache）中获取，避免频繁打爆 Jenkins。

#### 流水线目录与快速构建

主要模块：

- 目录列表：使用 `/api/jobs` 或 `/api/jobs?folder=...` 分页展示：
  - 左侧图标：文件夹 / 流水线 / 普通作业。
  - 中间显示 displayName。
  - 右侧 badge：类型 + 参数化标记。
  - 操作：
    - 点击名称：
      - 目录：进入下一级目录。
      - 流水线：选中为当前构建目标。
    - 「复制」按钮：复制 fullName。
- 面包屑与返回上级：  
  `window.__currentFolder` 控制当前目录，`backBtn` 回退一层。

- 参数区域：
  - 通过 `/api/job/params?jobName=...` 加载参数定义（`getJobParameters`）并渲染为 input/select。
  - 每个参数显示：
    - 是否必填（必填 / 可选）
    - 类型、默认值、枚举项、描述。
  - 填写参数后点击「立即触发构建」：
    - 调用 `/api/build`，后端会根据 Jenkins 作业参数定义过滤未知参数并校验必填。

- 构建触发后：
  - 根据返回值自动处理：
    - 直接有 `buildNumber`：立即启动实时日志 SSE。
    - 没有 `buildNumber` 但有 `queueId`：
      - 轮询 `/api/queue-item?queueId=` 获取最终构建号。
      - 超时则提示用户稍后在构建视图查看。

#### 实时日志弹窗

- 构建触发成功后，会调用 `openLogModal(jobName, buildNumber)` 打开居中的暗色弹窗：
  - title：`实时日志: {jobName} #{buildNumber}`
  - 内容通过 SSE 流实时追加。
- 日志流地址：`/mcp/log-stream?jobName=...&buildNumber=...`：
  - 服务端使用 Jenkins progressive log 接口分段推送。
  - JS 通过 `EventSource` 监听 log/end/error 事件。
- 弹窗可拖动（自定义 mousedown/mousemove 逻辑）。
- `cleanLogText` 会清除 ANSI 颜色码和特定敏感前缀。

### 2. 流水线全量列表视图

- 通过 `/api/jobs/recursive` 递归遍历 Jenkins 目录：
  - 有上限 `MAX_RECURSIVE_JOBS = 1000` 防止大规模实例压垮 Jenkins。
- 支持按名称过滤与跳转到快速构建视图 (`goTrigger(jobFullName)`）。

### 3. 构建历史与日志视图

- 输入任务全名（jobName）后：
  - 调用 `/api/job/builds?jobName=...&limit=20` 列出最近构建。
  - 每一行支持点击查看日志（同样用 SSE `/mcp/log-stream`）。
- 支持「重试最近失败构建」：
  - 调用 MCP 工具 `retry_last_failed_build`（见后文 MCP 工具）。
  - 自动触发重试，并在视图内显示原始失败号、重试号/队列 ID。

### 4. MCP 工具视图

- 通过 `/api/mcp/tools` 加载全部 MCP 工具清单（包括插件工具）。
- UI 提供一个通用调试面板：
  - 下拉选择工具名。
  - 使用 JSON 形式输入参数。
  - 点击「调用选中工具」后，调用 `/mcp/call`：
    - 后端调用 `callToolDirect`，自动抓取工具结果并返回 JSON。

### 5. 权限与审计视图

- 调用 `/api/audit` 获取审计日志（需 `X-Config-Token` 如果配置了）。
- 审计记录由后端 `addAuditLog` 写入内存 ring buffer：
  - 记录动作（`WEB_BUILD`、`QUEUE_ITEM`、`UPDATE_CONFIG`、`LOG_STREAM_START` 等）。
  - 记录参数摘要（例如 jobName、queueId、是否有 token、结果等）。
- UI 用简单列表展示，按时间逆序。

### 6. 连接配置视图

- 通过 `GET /api/config` 获取当前 Jenkins 配置：
  - `baseUrl`
  - `username`
  - `apiToken`：前端只会看到 `********` 或空字符串（后端已脱敏）。
  - `n8nWebhookUrl`：当前服务端保存的 n8n Chat Webhook（如未设置则为空字符串）。
- 可以在表单中修改后提交到 `POST /api/config`：
  - 请求体字段：
    - `baseUrl`（可选）：新的 Jenkins URL，必须以 `http` 或 `https` 开头；
    - `username`（可选）：新的 Jenkins 用户名；
    - `apiToken`（可选）：新的 Jenkins API Token / 密码；
    - `n8nWebhookUrl`（可选）：新的 n8n Webhook URL，必须以 `http` 或 `https` 开头（空字符串表示清空配置）。
  - 后端会校验 `baseUrl` 与 `n8nWebhookUrl` 的格式，非法时返回 400。
  - 会更新 `JenkinsClient` 内部的 `baseUrl/username/apiToken` 并重建 Axios 实例。
  - 会在进程内更新 `n8nWebhookUrl`，并在服务重启时使用 `N8N_WEBHOOK_URL` 作为初始值（如已设置）。
  - 审计日志记录此次配置变更（不记录明文 token，且只记录是否存在 n8n Webhook）。

---

## HTTP API 与 MCP 工具

### 1. Web HTTP API 概览（部分）

所有接口定义在 [server.ts](file:///root/01-jenkins-mcp/src/web/server.ts)。

- Jenkins 作业与构建
  - `GET /api/jobs?folder=...`  
    列出指定目录下的 Jenkins 作业与子目录。
  - `GET /api/jobs/recursive?folder=...`  
    递归列出所有流水线/目录（带上限）。
  - `POST /api/build`  
    触发构建（带参数校验和并发限制）。
  - `GET /api/logs?jobName&buildNumber`  
    获取一次性全量日志（纯文本）。
  - `GET /api/job/builds?jobName&limit`  
    获取最近构建列表。
  - `GET /api/job/searchBuilds?jobName&from&to&result&limit`  
    在时间/结果范围内搜索构建。
  - `GET /api/job/params?jobName`  
    获取作业参数定义。
  - `GET /api/job/health?jobName&window`  
    获取某个作业最近 N 次构建的健康度摘要。
  - `GET /api/queue-item?queueId`  
    查询队列项（用于从 queue ID 查最终 buildNumber）。

- MCP 相关
  - `GET /api/jenkins/stats`  
    Jenkins 实例统计（带缓存）。
  - `GET /api/mcp/tools`  
    MCP 工具列表。
  - `POST /mcp/call`  
    以 HTTP 方式调用 MCP 工具（内部调用 `callToolDirect`）。

- MCP HTTP Streamable / SSE
  - `GET /sse` + `POST /messages`  
    MCP SSE 模式。
  - `POST /mcp` / `POST /stream` + `GET/DELETE /mcp` / `/stream`  
    MCP HTTP Streamable 模式（支持多会话，使用 `mcp-session-id` 头）。
  - 这些使用 `StreamableHTTPServerTransport` 和 `SSEServerTransport`，由 `mcpServer` 统一处理。

- Web 控制台增强
  - `GET /mcp/log-stream?jobName&buildNumber&start&interval`  
    基于 Jenkins progressive log 的 SSE 端点。
  - `POST /n8n/chat-proxy`  
    代理到 n8n Chat webhook 的小工具（需要 `X-N8N-Webhook-Url` 头）。  
    - Web UI 中通过「连接配置 -> n8n Chat 嵌入设置」管理 Webhook；  
    - 前端在调用时会将当前 Webhook 写入 `X-N8N-Webhook-Url`，后端负责转发到 n8n。

- 配置与审计
  - `GET /api/config`  
    获取 Jenkins 连接配置（token 已脱敏，且可能需要 `X-Config-Token`）。
  - `POST /api/config`  
    更新 Jenkins 连接配置（审计记录）。
  - `GET /api/audit`  
    获取审计日志列表。

- 健康检查与监控
  - `GET /api/health`  
    返回 MCP + Jenkins 健康状态：
    - `ok`
    - `jenkins.ok/status/url/message`
    - `uptimeMs`
    - `timestamp`
  - `GET /api/metrics`  
    基础运行指标：
    - `totalRequests`, `totalErrors`, `lastRequestAt`, `lastErrorAt`
    - MCP SSE 会话是否活跃、session 数量
    - 进程内存使用（rss / heapTotal / heapUsed / external）

### 2. MCP 工具列表（内置）

全部实现于 [mcp-server.ts](file:///root/01-jenkins-mcp/src/mcp-server.ts) 中：

- `list_jenkins_jobs`
- `build_jenkins_job`
- `get_build_log`
- `list_recent_builds`
- `get_job_parameters`
- `tail_build_log`
- `get_queue_item`
- `search_builds`
- `list_all_pipelines`
- `retry_last_failed_build`
- `list_nodes_status`

每个工具都定义：

- `name`
- `description`
- `inputSchema`（Zod 风格 JSON schema）

`callToolDirect(name, args)` 中通过 switch 将工具名映射到对应逻辑，并调用 `JenkinsClient`。

---

## 核心代码逻辑解析

### 1. JenkinsClient（Jenkins 接入层）

文件：[jenkins-client.ts](file:///root/01-jenkins-mcp/src/jenkins-client.ts)

主要职责：

- 管理 Jenkins 连接配置和 Axios 实例。
- 对 Jenkins API 进行**二次封装**，对上层暴露稳定的 TypeScript 接口。
- 做参数合法性校验、错误封装和友好错误消息。

关键点：

- 构造函数负责：
  - 读取 `.env` 和进程环境；
  - 填充 `baseUrl/username/apiToken`；
  - 创建 `axios.create({ baseURL, auth })`；
  - 凭据缺失时打印警告。

- `updateConfig({ baseUrl, username, apiToken })`：
  - 在 Web 配置界面更新后动态刷新 Axios 实例，避免重启服务。

- `getConfig()`：
  - 返回的 `apiToken` 已脱敏，前端只拿到 `********` 或空字符串，防止泄露。

- `encodeFolderPath` / `encodeJobName`：
  - 将用户输入的 `folder` / `jobName` 正规化为 Jenkins API 需要的路径形式。
  - 做空值检查，避免产生非法 URL。

- `listJobs` / `listJobsBasic`：
  - 主查询会请求包含参数定义的字段，用以区分参数化作业。
  - 如出错，会回退到轻量版列表。

- `buildJob` / `getRecentBuilds` / `searchBuilds` / `getBuildLog`：
  - 对 Jenkins 标准 API 进行简单封装，并统一使用 `toFriendlyAxiosError` 提供语义化错误消息。

- `getProgressiveLog(jobName, buildNumber, start)`：
  - 使用 Jenkins progressive log 接口，支持增量获取日志（用于 SSE）。

- `getJobParameters` / `getJobHealthSummary`：
  - 用于 Web 参数界面和健康度统计。

- `getQueueItem` / `setJobEnabled` / `stopBuild` / `getJobConfigXml` / `listNodesStatus`：
  - 对应 Jenkins 队列、作业启停、配置、节点状态等管理接口。

- `ping()`：
  - 调用 `/api/json?tree=mode,quietingDown` 轻量检测 Jenkins 是否存活。
  - 返回 `{ ok, status, url, message? }`，供 `/api/health` 使用。

### 2. MCP Server（工具与插件）

文件：[mcp-server.ts](file:///root/01-jenkins-mcp/src/mcp-server.ts)

- 初始化 MCP Server：

  ```ts
  export const mcpServer = new Server({
    name: 'jenkins-mcp-server',
    version: '1.0.0',
  });

  (mcpServer as any).registerCapabilities({ tools: {} });
  ```

- 工具定义：每个工具都有 `Tool` 对象 + 对应 case 逻辑。
- `Validators`：统一的入参校验工具，避免重复校验逻辑。
- 插件系统：
  - 根据 `JENKINS_MCP_PLUGIN_DIR` 或默认 `./plugins` 加载 `.js/.mjs` 文件。
  - 每个插件导出 `tool` 和 `handle(client, args) => Promise<any>`。
  - 使用 `pluginHandlers` map 注册，避免与内置工具重名。
- `callToolDirect(name, args)`：
  - `switch` 处理内置工具。
  - 未命中时尝试在 `pluginHandlers` 中查找。
  - 统一捕获错误并返回 `isError` 标记 + 文本内容，便于 HTTP 层处理。

### 3. Web Server（Express）

文件：[web/server.ts](file:///root/01-jenkins-mcp/src/web/server.ts)

职责：

- 提供 Web 控制台所需的 REST API。
- 暴露 MCP 的 HTTP/SSE 端点。
- 提供健康检查与指标接口。
- 统一静态资源服务。

重要逻辑：

- 通用日志与计数：
  - 中间件记录每个 HTTP 请求的 method、url、status、耗时。
  - 同时维护：
    - `totalRequests/totalErrors/lastRequestAt/lastErrorAt`，用于 `/api/metrics`。

- 审计日志：
  - `auditLogs` 使用内存数组记录最近 100 条操作。
  - 所有关键行为（构建、队列查询、配置更新、日志流启动等）都会调用 `addAuditLog`。

- 配置鉴权：
  - 读取 `JMCP_CONFIG_TOKEN`，如果有值：
    - `/api/config` 和 `/api/audit` 需要 `X-Config-Token` 匹配才能访问。

- 构建并发保护：
  - `JMCP_MAX_CONCURRENT_BUILDS` 控制 `/api/build` 同时执行的请求数。
  - 超出时返回 429，并不会继续调用 Jenkins。

- 健康 & 监控：
  - `/api/health` 使用 `client.ping()` + `process.uptime()` 组成健康体。
  - `/api/metrics` 使用在日志中间件维护的计数 + `process.memoryUsage()` 返回简单指标。

- MCP HTTP / SSE：
  - 使用 `SSEServerTransport` 和 `StreamableHTTPServerTransport` 处理 `/sse`、`/messages` 和 `/mcp`/`/stream`。
  - 管理 `httpStreamableTransports` 映射，支持多 session。

---

## 扩展开发指南

### 1. 扩展一个新的 MCP 工具（内置）

适合核心 Jenkins 能力、与前端紧密配合的场景。

步骤概览：

1. 在 [mcp-server.ts](file:///root/01-jenkins-mcp/src/mcp-server.ts) 中添加 `Tool` 定义：

   ```ts
   const MyNewTool: Tool = {
     name: 'my_new_tool',
     description: '说明新工具用途',
     inputSchema: {
       type: 'object',
       properties: {
         jobName: { type: 'string', description: 'Jenkins 作业全名' },
       },
       required: ['jobName'],
     },
   };
   ```

2. 在 `listAllTools` 或对应工具数组中加入 `MyNewTool`。

3. 在 `callToolDirect` 的 `switch (name)` 中增加 `case 'my_new_tool':`：
   - 使用 `Validators` 校验参数。
   - 调用 `jenkinsClient` 对应方法或新增方法。
   - 返回标准 MCP `content` 结构（或简化为 JSON 字符串）。

4. 如需 Web UI 支持：
   - 在 `/api/mcp/tools` 已自动返回工具清单。
   - 可以在前端 MCP 工具视图中选择这个工具，并在 JSON 参数框中输入参数手动调试。

### 2. 以插件形式扩展 MCP

适合不想修改主项目代码，或者把一些「环境特定工具」独立为插件的场景。

- 在 `JENKINS_MCP_PLUGIN_DIR` 指定的目录下，创建一个 `.js` 或 `.mjs` 文件，例如 `my-plugin.js`：

  ```js
  export const tool = {
    name: 'custom_check_something',
    description: '自定义检查逻辑',
    inputSchema: {
      type: 'object',
      properties: {
        foo: { type: 'string' },
      },
    },
  };

  export async function handle(client, args) {
    // client 是 JenkinsClient 实例
    // 在这里写自定义逻辑
    return {
      content: [{ type: 'text', text: 'OK' }],
    };
  }
  ```

- 重启 MCP Server 后，该工具会出现在 `GET /api/mcp/tools` 和 MCP 工具列表中。
- 项目内置了示例插件，可直接参考并运行：
  - [plugins/pipeline_status.js](file:///root/01-jenkins-mcp/plugins/pipeline_status.js)
  - [plugins/recent_failed_builds.js](file:///root/01-jenkins-mcp/plugins/recent_failed_builds.js)

### 3. 扩展 Web API 与 UI

- 新增 API：
  - 在 [server.ts](file:///root/01-jenkins-mcp/src/web/server.ts) 中新增路由：
    - 尽量使用统一的错误处理风格（400 校验错误、500 内部错误）。
    - 视情况加入 `addAuditLog` 记录操作。
- 前端 UI：
  - 复用现有设计 token：
    - 字体：`--font-*`
    - 间距：`--space-*`
    - 圆角：`--radius-*`
    - 阴影：`--shadow-*`
  - 遵循现有布局模式：
    - 新视图用一个 `<div id="viewSomething" style="display:none;">` 包装。
    - 在 JS 中通过 `switchView('viewSomething')` 管理显示/隐藏。

---

## 部署与运维

### 1. 手工部署（裸机 / 虚机）

1. 构建：

   ```bash
   npm install
   npm run build
   ```

2. 运行 MCP Server（如果需要 stdio 模式）：

   ```bash
   npm start   # node dist/index.js
   ```

3. 启动 Web Server：

   ```bash
   npm run serve   # node dist/web/server.js
   ```

4. 在系统服务中配置：
   - 使用 systemd / supervisor 等守护 `node dist/web/server.js` 和 MCP 进程。
   - 通过 Nginx/Ingress 做反向代理和 TLS。

### 2. Docker / Docker Compose

示例配置：[docker-compose.yml](file:///root/01-jenkins-mcp/docker-compose.yml)

关键点：

- 服务名称：`jenkins-mcp`
- 镜像：`jenkins-mcp:v1.1`（需要你在 CI 或本地构建好该镜像）
- 环境变量：
  - `JENKINS_MCP_PLUGIN_DIR=/plugins`
  - `JENKINS_URL/JENKINS_USERNAME/JENKINS_API_TOKEN`
  - `JMCP_UI_AUTH_ENABLED/JMCP_UI_AUTH_USERNAME/JMCP_UI_AUTH_PASSWORD/JMCP_UI_AUTH_TTL_MINUTES`
- 挂载卷：
  - `./plugins:/plugins`  插件目录
  - `./jenkins_home:/var/jenkins_home`  Jenkins 数据（如果 Jenkins 本身也在容器内）
  - `./public:/app/public:ro`  静态前端资源
- 端口：
  - `3000:3000`  暴露 Web 控制台
- 日志轮转：
  - `max-size: 10m`, `max-file: 3`
- 健康检查：
  - 默认示例检查 `http://localhost:8080/login`（Jenkins 自身），你可以改为：
    - MCP 健康：`http://jenkins-mcp:3000/api/health`

> 具体镜像构建方式请根据你的 Dockerfile 和 CI 流程调整，一般为：  
> `docker build -t jenkins-mcp:v1.1 .`

### 3. Dockerfile 构建与运行（单容器）

最小构建与运行方式：

```bash
docker build -t jenkins-mcp:local .
docker run --rm -p 3000:3000 \
  -e JENKINS_URL=http://your-jenkins-host:8080 \
  -e JENKINS_USERNAME=your-user \
  -e JENKINS_API_TOKEN=your-api-token \
  jenkins-mcp:local
```

---

## 安全与最佳实践

- 永远不要把 Jenkins 凭据写死在代码里，只通过环境变量/secret 管理。
- 为生产环境配置：
  - `JMCP_CONFIG_TOKEN`，保护配置和审计接口。
  - 合适的 `JMCP_MAX_CONCURRENT_BUILDS`，防止多人同时触发造成负载冲击。
- 前后端均不向任何日志输出明文 `apiToken`。
- 使用 `GET /api/health` 和 `/api/metrics` 接入你的监控系统（Prometheus/Grafana 等）：
  - 若已有 Prometheus，可以通过 sidecar/adapter 将 JSON 指标转成 Prometheus 格式。

---

如果你希望，我可以在这个基础上再帮你拆分出：

- 单独的「前端 UI 设计规范」小文档（颜色、字体、间距、组件形态）。
- 或者「MCP 工具开发手册」，专门面向扩展 Jenkins 能力的同事使用。
