import express, { Request, Response } from 'express';
import cors from 'cors';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { randomUUID } from 'node:crypto';
import axios from 'axios';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  isInitializeRequest,
} from '@modelcontextprotocol/sdk/types.js';
import { JenkinsClient } from '../jenkins-client.js';
import { JenkinsItem, JobParameterDefinition } from '../jenkins-client.js';
import { mcpServer, listAllTools, callToolDirect } from '../mcp-server.js';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '../../');

const app = express();
app.use(cors());
app.use(express.json());

const client = new JenkinsClient();

let totalRequests = 0;
let totalErrors = 0;
let lastRequestAt = 0;
let lastErrorAt: number | null = null;

app.use((req, res, next) => {
  const start = Date.now();
  res.on('finish', () => {
    const cost = Date.now() - start;
    const now = Date.now();
    const method = req.method;
    const url = req.originalUrl || req.url;
    const status = res.statusCode;
    totalRequests += 1;
    lastRequestAt = now;
    if (status >= 500) {
      totalErrors += 1;
      lastErrorAt = now;
    }
    process.stdout.write(`[HTTP] ${method} ${url} ${status} ${cost}ms\n`);
  });
  next();
});

// 简单的内存审计日志
const auditLogs: any[] = [];
const addAuditLog = (action: string, details: any) => {
  auditLogs.unshift({
    id: randomUUID(),
    timestamp: Date.now(),
    action,
    details,
  });
  if (auditLogs.length > 100) auditLogs.pop();
};

const CONFIG_TOKEN = process.env.JMCP_CONFIG_TOKEN || '';

const requireConfigAuth = (req: Request, res: Response, next: () => void) => {
  if (!CONFIG_TOKEN) {
    next();
    return;
  }
  const token = req.header('x-config-token');
  if (!token || token !== CONFIG_TOKEN) {
    res.status(401).json({ error: 'unauthorized' });
    return;
  }
  next();
};

let n8nWebhookUrl = process.env.N8N_WEBHOOK_URL || '';


let mcpSseTransport: SSEServerTransport | undefined = undefined;
const httpStreamableTransports: { [sessionId: string]: StreamableHTTPServerTransport } = {};

const MAX_CONCURRENT_BUILDS = Number(process.env.JMCP_MAX_CONCURRENT_BUILDS ?? 10);
let ongoingBuildRequests = 0;

const UI_AUTH_ENABLED = (() => {
  const raw = String(process.env.JMCP_UI_AUTH_ENABLED || '').toLowerCase();
  return raw === 'true' || raw === '1';
})();
const UI_AUTH_USERNAME = process.env.JMCP_UI_AUTH_USERNAME || 'admin';
const UI_AUTH_PASSWORD = process.env.JMCP_UI_AUTH_PASSWORD || 'admin';
const UI_AUTH_TTL_MINUTES = (() => {
  const raw = Number(process.env.JMCP_UI_AUTH_TTL_MINUTES ?? 480);
  if (!Number.isFinite(raw) || raw <= 0) return 480;
  return Math.floor(raw);
})();
const uiTokens = new Map<string, number>();
const issueUiToken = (): string => {
  const token = randomUUID();
  const expiresAt = Date.now() + UI_AUTH_TTL_MINUTES * 60 * 1000;
  uiTokens.set(token, expiresAt);
  return token;
};
const isUiAuthed = (req: Request): boolean => {
  if (!UI_AUTH_ENABLED) return true;
  const t = (req.header('x-ui-auth-token') || (req.query.token as string) || '').trim();
  if (!t) return false;
  const expiresAt = uiTokens.get(t);
  if (!expiresAt) return false;
  if (Date.now() >= expiresAt) {
    uiTokens.delete(t);
    return false;
  }
  return true;
};
const requireUiAuth = (req: Request, res: Response, next: () => void) => {
  if (!UI_AUTH_ENABLED) {
    next();
    return;
  }
  if (isUiAuthed(req)) {
    next();
    return;
  }
  res.status(401).json({ error: 'unauthorized', uiAuthRequired: true });
};

app.get('/auth/status', (req: Request, res: Response) => {
  const authed = isUiAuthed(req);
  res.json({ enabled: UI_AUTH_ENABLED, authenticated: authed });
});

app.post('/auth/login', (req: Request, res: Response) => {
  const { username, password } = req.body || {};
  if (!UI_AUTH_ENABLED) {
    res.json({ token: '' });
    return;
  }
  if (String(username) === UI_AUTH_USERNAME && String(password) === UI_AUTH_PASSWORD) {
    const token = issueUiToken();
    addAuditLog('UI_LOGIN', { username: String(username) });
    res.json({ token });
    return;
  }
  res.status(401).json({ error: 'invalid credentials' });
});

app.post('/auth/logout', (req: Request, res: Response) => {
  const t = (req.header('x-ui-auth-token') || (req.body && req.body.token) || '').trim();
  if (t) uiTokens.delete(t);
  res.json({ ok: true });
});

const parseOptionalNumber = (value: unknown, fieldName: string): number | undefined => {
  if (value === undefined) {
    return undefined;
  }
  const raw = Array.isArray(value) ? value[0] : value;
  const n = typeof raw === 'string' ? Number(raw) : Number(raw);
  if (!Number.isFinite(n)) {
    throw new Error(`${fieldName} 必须是数字`);
  }
  return n;
};

app.use('/api', requireUiAuth);
app.get('/api/jobs', async (req: Request, res: Response) => {
  try {
    const folder = (req.query.folder as string) || undefined;
    const items = await client.listJobs(folder);
    res.json({ folder: folder ?? '/', items });
  } catch (e: any) {
    res.status(500).json({ error: e?.message ?? 'error' });
  }
});

app.post('/api/build', async (req: Request, res: Response) => {
  if (ongoingBuildRequests >= MAX_CONCURRENT_BUILDS) {
    res.status(429).json({ error: 'too many concurrent build requests' });
    return;
  }
  ongoingBuildRequests += 1;
  try {
    const { jobName, parameters } = req.body || {};
    if (!jobName) {
      res.status(400).json({ error: 'jobName required' });
      return;
    }
    if (parameters && (typeof parameters !== 'object' || Array.isArray(parameters))) {
      res.status(400).json({ error: 'parameters must be an object' });
      return;
    }
    let validatedParams = parameters as Record<string, any> | undefined;
    if (validatedParams && Object.keys(validatedParams).length > 0) {
      const defs: JobParameterDefinition[] = await client.getJobParameters(jobName);
      if (Array.isArray(defs) && defs.length > 0) {
        const allowed = new Set(defs.map(d => d.name));
        const keys = Object.keys(validatedParams);
        const unknown = keys.filter(k => !allowed.has(k));
        if (unknown.length > 0) {
          res.status(400).json({ error: `Unknown parameters: ${unknown.join(', ')}` });
          return;
        }
        const missingRequired = defs.filter(d => d.required && !keys.includes(d.name));
        if (missingRequired.length > 0) {
          res.status(400).json({ error: `Missing required parameters: ${missingRequired.map(d => d.name).join(', ')}` });
          return;
        }
        const filtered: Record<string, any> = {};
        keys.forEach(k => {
          if (allowed.has(k)) filtered[k] = (validatedParams as Record<string, any>)[k];
        });
        validatedParams = filtered;
      } else {
        res.status(400).json({ error: 'Job has no parameter definitions but parameters were provided' });
        return;
      }
    }
    const result = await client.buildJob(jobName, validatedParams);
    addAuditLog('WEB_BUILD', { jobName, parameters: validatedParams, result });
    res.json(result);
  } catch (e: any) {
    res.status(500).json({ error: e?.message ?? 'error' });
  } finally {
    ongoingBuildRequests -= 1;
  }
});

app.get('/api/logs', async (req: Request, res: Response) => {
  try {
    const jobName = req.query.jobName as string;
    const buildNumber = Number(req.query.buildNumber);
    if (!jobName || !buildNumber) {
      res.status(400).json({ error: 'jobName and buildNumber required' });
      return;
    }
    const log = await client.getBuildLog(jobName, buildNumber);
    res.type('text/plain').send(log);
  } catch (e: any) {
    res.status(500).json({ error: e?.message ?? 'error' });
  }
});

app.get('/api/job/builds', async (req: Request, res: Response) => {
  try {
    const jobName = req.query.jobName as string;
    const limit = Number(req.query.limit ?? 10);
    if (!jobName) {
      res.status(400).json({ error: 'jobName required' });
      return;
    }
    const builds = await client.getRecentBuilds(jobName, limit);
    res.json(builds);
  } catch (e: any) {
    res.status(500).json({ error: e?.message ?? 'error' });
  }
});

app.get('/api/job/searchBuilds', async (req: Request, res: Response) => {
  try {
    const jobName = req.query.jobName as string;
    if (!jobName) {
      res.status(400).json({ error: 'jobName required' });
      return;
    }
    let fromTimestamp: number | undefined;
    let toTimestamp: number | undefined;
    let limit: number | undefined;
    try {
      fromTimestamp = parseOptionalNumber(req.query.from, 'from');
      toTimestamp = parseOptionalNumber(req.query.to, 'to');
      limit = parseOptionalNumber(req.query.limit, 'limit');
    } catch (err: any) {
      res.status(400).json({ error: err?.message ?? 'invalid query parameters' });
      return;
    }
    const result = (req.query.result as string) || undefined;
    const builds = await client.searchBuilds(jobName, { fromTimestamp, toTimestamp, result, limit });
    res.json(builds);
  } catch (e: any) {
    res.status(500).json({ error: e?.message ?? 'error' });
  }
});

// 队列项查询（用于从队列获取最终构建号）
app.get('/api/queue-item', async (req: Request, res: Response) => {
  try {
    const queueIdRaw = req.query.queueId;
    const queueId = typeof queueIdRaw === 'string' ? Number(queueIdRaw) : Number(queueIdRaw ?? NaN);
    if (!Number.isFinite(queueId) || queueId <= 0) {
      res.status(400).json({ error: 'queueId 必须是正数字' });
      return;
    }
    const item = await client.getQueueItem(queueId);
    addAuditLog('QUEUE_ITEM', { queueId, hasExecutable: !!item?.executable?.number });
    res.json(item);
  } catch (e: any) {
    res.status(500).json({ error: e?.message ?? 'error' });
  }
});

// 构建健康度摘要
app.get('/api/job/health', async (req: Request, res: Response) => {
  try {
    const jobName = req.query.jobName as string;
    const windowSize = req.query.window ? Number(req.query.window) : 20;
    if (!jobName) {
      res.status(400).json({ error: 'jobName required' });
      return;
    }
    if (!Number.isFinite(windowSize) || windowSize <= 0) {
      res.status(400).json({ error: 'window 必须是正数字' });
      return;
    }
    const summary = await client.getJobHealthSummary(jobName, windowSize);
    res.json(summary);
  } catch (e: any) {
    res.status(500).json({ error: e?.message ?? 'error' });
  }
});

app.use('/n8n', requireUiAuth);
app.post('/n8n/chat-proxy', async (req: Request, res: Response) => {
  try {
    const upstream = req.header('x-n8n-webhook-url');
    if (!upstream || typeof upstream !== 'string') {
      res.status(400).json({ error: '缺少 X-N8N-Webhook-Url 请求头' });
      return;
    }
    if (!upstream.startsWith('http://') && !upstream.startsWith('https://')) {
      res.status(400).json({ error: 'X-N8N-Webhook-Url 必须是 http/https URL' });
      return;
    }

    const url = new URL(upstream);
    const originalSearchParams = url.searchParams;
    Object.entries(req.query).forEach(([key, value]) => {
      if (Array.isArray(value)) {
        value.forEach((v) => originalSearchParams.append(key, String(v)));
      } else if (value !== undefined) {
        originalSearchParams.set(key, String(value));
      }
    });

    const targetUrl = url.toString();

    const upstreamResponse = await axios.request({
      url: targetUrl,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      data: req.body,
      validateStatus: () => true,
    });

    const contentType = upstreamResponse.headers['content-type'];
    if (contentType) {
      res.setHeader('Content-Type', contentType as string);
    }
    res.status(upstreamResponse.status);
    res.send(upstreamResponse.data);
  } catch (e: any) {
    res.status(500).json({ error: e?.message ?? 'n8n Chat 代理失败' });
  }
});

app.use('/mcp/log-stream', requireUiAuth);
app.get('/mcp/log-stream', (req: Request, res: Response) => {
  const jobName = req.query.jobName as string;
  const buildNumberRaw = req.query.buildNumber;
  const startRaw = req.query.start;
  const intervalRaw = req.query.interval;

  if (!jobName || typeof jobName !== 'string') {
    res.status(400).json({ error: 'jobName 必须是非空字符串' });
    return;
  }

  const buildNumber = typeof buildNumberRaw === 'string' ? Number(buildNumberRaw) : Number(buildNumberRaw ?? NaN);
  if (!Number.isFinite(buildNumber) || buildNumber <= 0) {
    res.status(400).json({ error: 'buildNumber 必须是正数字' });
    return;
  }

  let start = 0;
  if (startRaw !== undefined) {
    const n = typeof startRaw === 'string' ? Number(startRaw) : Number(startRaw ?? NaN);
    if (!Number.isFinite(n) || n < 0) {
      res.status(400).json({ error: 'start 必须是非负数字' });
      return;
    }
    start = n;
  }

  let intervalMs = 2000;
  if (intervalRaw !== undefined) {
    const n = typeof intervalRaw === 'string' ? Number(intervalRaw) : Number(intervalRaw ?? NaN);
    if (!Number.isFinite(n) || n <= 0) {
      res.status(400).json({ error: 'interval 必须是正数字（毫秒）' });
      return;
    }
    intervalMs = n;
  }

  addAuditLog('LOG_STREAM_START', { jobName, buildNumber, start, intervalMs });
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  let closed = false;
  req.on('close', () => {
    closed = true;
  });

  const sendEvent = (event: string, data: any) => {
    if (closed) return;
    const payload = typeof data === 'string' ? data : JSON.stringify(data);
    res.write(`event: ${event}\n`);
    res.write(`data: ${payload}\n\n`);
  };

  sendEvent('init', { jobName, buildNumber, start });

  const loop = async () => {
    let offset = start;
    while (!closed) {
      try {
        const chunk = await client.getProgressiveLog(jobName, buildNumber, offset);
        if (closed) break;
        if (chunk.text) {
          sendEvent('log', {
            text: chunk.text,
            start: offset,
            size: chunk.size,
            more: chunk.more,
          });
        }
        offset = chunk.size;
        if (!chunk.more) {
          sendEvent('end', { finalSize: chunk.size });
          res.end();
          break;
        }
      } catch (e: any) {
        sendEvent('error', { message: e?.message ?? 'progressive log error' });
        res.end();
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
  };

  void loop();
});

app.get('/api/job/params', async (req: Request, res: Response) => {
  try {
    const jobName = req.query.jobName as string;
    if (!jobName) {
      res.status(400).json({ error: 'jobName required' });
      return;
    }
    const params: JobParameterDefinition[] = await client.getJobParameters(jobName);
    addAuditLog('FETCH_PARAMS', { jobName, count: Array.isArray(params) ? params.length : 0 });
    res.json(params);
  } catch (e: any) {
    res.status(500).json({ error: e?.message ?? 'error' });
  }
});

app.get('/api/nodes/status', async (req: Request, res: Response) => {
  try {
    const nodes = await client.listNodesStatus();
    res.json(nodes);
  } catch (e: any) {
    res.status(500).json({ error: e?.message ?? 'error' });
  }
});

const MAX_RECURSIVE_JOBS = 1000;

app.get('/api/jobs/recursive', async (req: Request, res: Response) => {
  try {
    const folder = (req.query.folder as string) || undefined;
    const visited = new Set<string>();
    const all: JenkinsItem[] = [];
    const walk = async (f?: string) => {
      if (all.length >= MAX_RECURSIVE_JOBS) return;
      const key = f || '/';
      if (visited.has(key)) return;
      visited.add(key);
      const items = await client.listJobs(f);
      for (const item of items) {
        if (all.length >= MAX_RECURSIVE_JOBS) break;
        all.push(item);
      }
      const subFolders = items.filter((i) => i.type === 'folder');
      for (const sf of subFolders) {
        if (all.length >= MAX_RECURSIVE_JOBS) break;
        await walk(sf.fullName || sf.name);
      }
    };
    await walk(folder);
    res.json({ folder: folder ?? '/', items: all, truncated: all.length >= MAX_RECURSIVE_JOBS });
  } catch (e: any) {
    res.status(500).json({ error: e?.message ?? 'error' });
  }
});

type JenkinsStatsPayload = {
  pipelines: number;
  jobs: number;
  folders: number;
  todayBuilds: number;
  failingJobs: number;
  mcpTools: number;
  scannedJobsForBuilds: number;
  jenkinsUrl: string;
  error: string | null;
  generatedAt: number;
};

const STATS_TTL_MS = 60000;
const STATS_MAX_JOBS = 2000;
const STATS_MAX_PIPELINES_FOR_BUILDS = 100;
const STATS_BUILD_CONCURRENCY = 10;

type GetCacheEntry = {
  value: any;
  createdAt: number;
};

type GetCacheOptions = {
  ttlMs: number;
  maxSize: number;
};

const createGetCacheMiddleware = (options: GetCacheOptions) => {
  const ttlMs = options.ttlMs;
  const maxSize = options.maxSize;
  const store = new Map<string, GetCacheEntry>();
  const evictIfNeeded = () => {
    if (store.size <= maxSize) return;
    const iterator = store.keys();
    const first = iterator.next();
    if (!first.done) {
      store.delete(first.value);
    }
  };
  return (req: Request, res: Response, next: () => void) => {
    if (req.method !== 'GET') {
      next();
      return;
    }
    const key = req.originalUrl || req.url;
    const now = Date.now();
    const cached = store.get(key);
    if (cached && now - cached.createdAt < ttlMs) {
      res.json(cached.value);
      return;
    }
    const originalJson = res.json.bind(res);
    res.json = (body: any) => {
      store.set(key, { value: body, createdAt: Date.now() });
      evictIfNeeded();
      return originalJson(body);
    };
    next();
  };
};

let cachedStats: JenkinsStatsPayload | null = null;
let cachedStatsAt = 0;
let statsInFlight: Promise<JenkinsStatsPayload> | null = null;

async function computeJenkinsStats(): Promise<JenkinsStatsPayload> {
  const jenkinsUrl = process.env.JENKINS_URL || 'http://localhost:8080';
  try {
    const visited = new Set<string>();
    const all: JenkinsItem[] = [];
    const walk = async (f?: string) => {
      const key = f || '/';
      if (all.length >= STATS_MAX_JOBS) return;
      if (visited.has(key)) return;
      visited.add(key);
      const items = await client.listJobs(f);
      for (const item of items) {
        if (all.length >= STATS_MAX_JOBS) break;
        all.push(item);
      }
      const subFolders = items.filter((i) => i.type === 'folder');
      for (const sf of subFolders) {
        if (all.length >= STATS_MAX_JOBS) break;
        await walk(sf.fullName || sf.name);
      }
    };
    await walk(undefined);
    const pipelines = all.filter((i) => i.type === 'pipeline');
    const jobs = all.filter((i) => i.type === 'job');
    const folders = all.filter((i) => i.type === 'folder');
    let todayBuilds = 0;
    let failingJobs = 0;
    const now = Date.now();
    const d = new Date(now);
    d.setHours(0, 0, 0, 0);
    const startOfDay = d.getTime();
    const targets = pipelines.slice(0, STATS_MAX_PIPELINES_FOR_BUILDS);
    let index = 0;
    const worker = async () => {
      for (;;) {
        const current = index;
        if (current >= targets.length) return;
        index = current + 1;
        const item = targets[current];
        const jobName = item.fullName || item.name;
        if (!jobName) continue;
        try {
          const builds = await client.getRecentBuilds(jobName, 10);
          if (!Array.isArray(builds) || builds.length === 0) continue;
          const todays = builds.filter(
            (b) => typeof b.timestamp === 'number' && b.timestamp >= startOfDay,
          );
          if (todays.length === 0) continue;
          todayBuilds += todays.length;
          const todaysFailing = todays.filter(
            (b) => b && typeof b.result === 'string' && b.result !== 'SUCCESS',
          );
          if (todaysFailing.length > 0) {
            failingJobs += todaysFailing.length;
          }
        } catch {
        }
      }
    };
    const workers: Promise<void>[] = [];
    const workerCount = Math.min(STATS_BUILD_CONCURRENCY, targets.length);
    for (let i = 0; i < workerCount; i += 1) {
      workers.push(worker());
    }
    await Promise.all(workers);
    const tools = await listAllTools();
    return {
      pipelines: pipelines.length,
      jobs: jobs.length,
      folders: folders.length,
      todayBuilds,
      failingJobs,
      mcpTools: tools.length,
      scannedJobsForBuilds: targets.length,
      jenkinsUrl,
      error: null,
      generatedAt: now,
    };
  } catch (e: any) {
    const jenkinsUrl = process.env.JENKINS_URL || 'http://localhost:8080';
    return {
      pipelines: 0,
      jobs: 0,
      folders: 0,
      todayBuilds: 0,
      failingJobs: 0,
      mcpTools: 0,
      scannedJobsForBuilds: 0,
      jenkinsUrl,
      error: e?.message ?? 'error',
      generatedAt: Date.now(),
    };
  }
}

async function getJenkinsStatsCached(): Promise<JenkinsStatsPayload> {
  const now = Date.now();
  if (cachedStats && now - cachedStatsAt < STATS_TTL_MS) {
    return cachedStats;
  }
  if (cachedStats && !statsInFlight) {
    statsInFlight = computeJenkinsStats()
      .then((result) => {
        cachedStats = result;
        cachedStatsAt = Date.now();
        statsInFlight = null;
        return result;
      })
      .catch(() => {
        statsInFlight = null;
        return cachedStats as JenkinsStatsPayload;
      });
    return cachedStats;
  }
  if (statsInFlight) {
    return statsInFlight;
  }
  statsInFlight = computeJenkinsStats().then((result) => {
    cachedStats = result;
    cachedStatsAt = Date.now();
    statsInFlight = null;
    return result;
  });
  if (cachedStats) {
    return cachedStats;
  }
  return statsInFlight;
}

const statsCacheMiddleware = createGetCacheMiddleware({ ttlMs: 5000, maxSize: 8 });

app.get('/api/jenkins/stats', statsCacheMiddleware, async (req: Request, res: Response) => {
  const stats = await getJenkinsStatsCached();
  res.json(stats);
});

app.get('/api/mcp/tools', async (req: Request, res: Response) => {
  try {
    const tools = await listAllTools();
    res.json(tools);
  } catch (e: any) {
    res.status(500).json({ error: e?.message ?? 'error' });
  }
});

app.post('/mcp/call', async (req: Request, res: Response) => {
  try {
    const body = req.body ?? {};
    const name = body.name;
    const args = body.arguments ?? {};
    if (!name || typeof name !== 'string') {
      res.status(400).json({ error: 'name 必须是非空字符串' });
      return;
    }
    if (args && (typeof args !== 'object' || Array.isArray(args))) {
      res.status(400).json({ error: 'arguments 必须是对象' });
      return;
    }
    const toolResult = await callToolDirect(name, args);
    if (!toolResult) {
      res.status(500).json({ error: '工具执行未返回结果' });
      return;
    }
    if ((toolResult as any).isError) {
      const contents = (toolResult as any).content;
      const first = Array.isArray(contents) && contents.length > 0 ? contents[0] : undefined;
      const msg =
        first && typeof first.text === 'string' && first.text
          ? first.text
          : '工具执行失败';
      res.status(500).json({ error: msg });
      return;
    }
    let parsed: any;
    const contents = (toolResult as any).content;
    if (Array.isArray(contents) && contents.length > 0 && typeof contents[0]?.text === 'string') {
      const text = contents[0].text as string;
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    } else if ((toolResult as any).result !== undefined) {
      parsed = (toolResult as any).result;
    } else {
      parsed = toolResult;
    }
    res.json({ name, result: parsed });
  } catch (e: any) {
    res.status(500).json({ error: e?.message ?? 'error' });
  }
});

app.get('/sse', async (req: Request, res: Response) => {
  try {
    if (mcpSseTransport) {
      res.status(409).json({ error: '已有活动的 MCP SSE 会话，请先断开后再重连' });
      return;
    }

    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');

    const transport = new SSEServerTransport('/messages', res);
    mcpSseTransport = transport;

    const cleanup = () => {
      if (mcpSseTransport === transport) {
        mcpSseTransport = undefined;
      }
    };

    res.on('close', cleanup);
    res.on('error', cleanup as any);

    await mcpServer.connect(transport);
  } catch (e: any) {
    const message = e?.message ?? 'SSE 初始化失败';
    mcpSseTransport = undefined;
    if (!res.headersSent) {
      res.status(500).json({ error: message });
    } else {
      res.write(`event: error\n`);
      res.write(`data: ${JSON.stringify({ message })}\n\n`);
      res.end();
    }
  }
});

app.post('/messages', async (req: Request, res: Response) => {
  try {
    if (!mcpSseTransport) {
      res.status(503).json({ error: 'MCP SSE 传输尚未初始化，请先建立 /sse 连接' });
      return;
    }
    if (!req.body || typeof req.body !== 'object') {
      res.status(400).json({ error: '请求体必须是 JSON 对象' });
      return;
    }
    await mcpSseTransport.handlePostMessage(req, res);
  } catch (e: any) {
    res.status(500).json({ error: e?.message ?? '消息处理失败' });
  }
});

app.post('/mcp', async (req: Request, res: Response) => {
  try {
    const rawHeader = req.headers['mcp-session-id'];
    const sessionId =
      typeof rawHeader === 'string'
        ? rawHeader
        : Array.isArray(rawHeader)
        ? rawHeader[0]
        : undefined;

    let transport: StreamableHTTPServerTransport | undefined;

    if (sessionId) {
      transport = httpStreamableTransports[sessionId];
      if (!transport) {
        res.status(400).json({
          jsonrpc: '2.0',
          error: {
            code: -32000,
            message: '无效的 mcp-session-id',
          },
          id: null,
        });
        return;
      }
    } else {
      const body = req.body;
      if (!body || typeof body !== 'object') {
        res.status(400).json({
          jsonrpc: '2.0',
          error: {
            code: -32600,
            message: '请求体必须是 JSON 对象',
          },
          id: null,
        });
        return;
      }

      if (!isInitializeRequest(body as any)) {
        res.status(400).json({
          jsonrpc: '2.0',
          error: {
            code: -32000,
            message: '缺少 mcp-session-id 且请求不是 initialize',
          },
          id: (body as any).id ?? null,
        });
        return;
      }

      transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (newSessionId) => {
          httpStreamableTransports[newSessionId] = transport as StreamableHTTPServerTransport;
        },
        enableDnsRebindingProtection: false,
      });

      transport.onclose = () => {
        const currentId = transport?.sessionId;
        if (currentId && httpStreamableTransports[currentId]) {
          delete httpStreamableTransports[currentId];
        }
      };

      await mcpServer.connect(transport);
    }

    await transport.handleRequest(req, res, req.body);
  } catch (e: any) {
    const body = req.body as any;
    res.status(500).json({
      jsonrpc: '2.0',
      error: {
        code: -32000,
        message: e?.message ?? 'HTTP Streamable 处理失败',
      },
      id: body && typeof body === 'object' ? body.id ?? null : null,
    });
  }
});

app.post('/stream', async (req: Request, res: Response) => {
  try {
    const rawHeader = req.headers['mcp-session-id'];
    const sessionId =
      typeof rawHeader === 'string'
        ? rawHeader
        : Array.isArray(rawHeader)
        ? rawHeader[0]
        : undefined;

    let transport: StreamableHTTPServerTransport | undefined;

    if (sessionId) {
      transport = httpStreamableTransports[sessionId];
      if (!transport) {
        res.status(400).json({
          jsonrpc: '2.0',
          error: {
            code: -32000,
            message: '无效的 mcp-session-id',
          },
          id: null,
        });
        return;
      }
    } else {
      const body = req.body;
      if (!body || typeof body !== 'object') {
        res.status(400).json({
          jsonrpc: '2.0',
          error: {
            code: -32600,
            message: '请求体必须是 JSON 对象',
          },
          id: null,
        });
        return;
      }

      if (!isInitializeRequest(body as any)) {
        res.status(400).json({
          jsonrpc: '2.0',
          error: {
            code: -32000,
            message: '缺少 mcp-session-id 且请求不是 initialize',
          },
          id: (body as any).id ?? null,
        });
        return;
      }

      transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (newSessionId) => {
          httpStreamableTransports[newSessionId] = transport as StreamableHTTPServerTransport;
        },
        enableDnsRebindingProtection: false,
      });

      transport.onclose = () => {
        const currentId = transport?.sessionId;
        if (currentId && httpStreamableTransports[currentId]) {
          delete httpStreamableTransports[currentId];
        }
      };

      await mcpServer.connect(transport);
    }

    await transport.handleRequest(req, res, req.body);
  } catch (e: any) {
    const body = req.body as any;
    res.status(500).json({
      jsonrpc: '2.0',
      error: {
        code: -32000,
        message: e?.message ?? 'HTTP Streamable 处理失败',
      },
      id: body && typeof body === 'object' ? body.id ?? null : null,
    });
  }
});

const handleStreamableSessionRequest = async (req: Request, res: Response) => {
  const rawHeader = req.headers['mcp-session-id'];
  const sessionId =
    typeof rawHeader === 'string'
      ? rawHeader
      : Array.isArray(rawHeader)
      ? rawHeader[0]
      : undefined;

  if (!sessionId || !httpStreamableTransports[sessionId]) {
    res.status(400).send('Invalid or missing mcp-session-id');
    return;
  }

  const transport = httpStreamableTransports[sessionId];
  try {
    await transport.handleRequest(req, res);
  } catch (e: any) {
    if (!res.headersSent) {
      res.status(500).send(e?.message ?? 'HTTP Streamable 会话处理失败');
    } else {
      res.end();
    }
  }
};

app.get('/mcp', handleStreamableSessionRequest);
app.delete('/mcp', handleStreamableSessionRequest);
app.get('/stream', handleStreamableSessionRequest);
app.delete('/stream', handleStreamableSessionRequest);

app.get('/api/health', async (req: Request, res: Response) => {
  try {
    const ping = await client.ping();
    const uptimeMs = Math.floor(process.uptime() * 1000);
    res.json({
      ok: ping.ok,
      jenkins: ping,
      uptimeMs,
      timestamp: Date.now(),
    });
  } catch (e: any) {
    const uptimeMs = Math.floor(process.uptime() * 1000);
    res.status(500).json({
      ok: false,
      jenkins: {
        ok: false,
        status: 0,
        url: process.env.JENKINS_URL || '',
        message: e?.message ?? 'error',
      },
      uptimeMs,
      timestamp: Date.now(),
    });
  }
});

app.get('/api/metrics', (req: Request, res: Response) => {
  const mem = process.memoryUsage();
  const activeSessions = Object.keys(httpStreamableTransports).length;
  res.json({
    totalRequests,
    totalErrors,
    lastRequestAt,
    lastErrorAt,
    uptimeMs: Math.floor(process.uptime() * 1000),
    mcp: {
      sseActive: !!mcpSseTransport,
      activeSessions,
    },
    memory: {
      rss: mem.rss,
      heapTotal: mem.heapTotal,
      heapUsed: mem.heapUsed,
      external: mem.external,
    },
  });
});

app.get('/api/config', requireConfigAuth, (req: Request, res: Response) => {
  const cfg = client.getConfig();
  res.json({ ...cfg, n8nWebhookUrl });
});

app.post('/api/config', requireConfigAuth, (req: Request, res: Response) => {
  try {
    const { baseUrl, username, apiToken, n8nWebhookUrl: n8nUrlFromBody } = req.body;
    if (baseUrl && !baseUrl.startsWith('http')) {
      return res.status(400).json({ error: 'baseUrl 必须以 http 或 https 开头' });
    }
    if (typeof n8nUrlFromBody === 'string') {
      const trimmed = n8nUrlFromBody.trim();
      if (trimmed && !trimmed.startsWith('http://') && !trimmed.startsWith('https://')) {
        return res.status(400).json({ error: 'n8nWebhookUrl 必须以 http 或 https 开头' });
      }
      n8nWebhookUrl = trimmed;
    }
    client.updateConfig({ baseUrl, username, apiToken });
    addAuditLog('UPDATE_CONFIG', { baseUrl, username, hasToken: !!apiToken, hasN8nWebhook: !!n8nWebhookUrl });
    res.json({ message: '配置已更新', current: { ...client.getConfig(), n8nWebhookUrl } });
  } catch (e: any) {
    res.status(500).json({ error: e?.message ?? 'error' });
  }
});

app.get('/api/audit', requireConfigAuth, (req: Request, res: Response) => {
  res.json(auditLogs);
});
app.use('/', express.static(path.join(rootDir, 'public')));

const port = Number(process.env.PORT ?? 3000);
const server = app.listen(port, () => {
  process.stdout.write(`Web UI listening on http://localhost:${port}\n`);
});
