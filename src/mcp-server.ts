import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  Tool,
} from '@modelcontextprotocol/sdk/types.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { JenkinsClient, JenkinsItem } from './jenkins-client.js';

export const mcpServer = new Server({
  name: 'jenkins-mcp-server',
  version: '1.0.0',
});

(mcpServer as any).registerCapabilities({
  tools: {},
});

const jenkinsClient = new JenkinsClient();

type PluginHandler = (client: JenkinsClient, args: any) => Promise<any>;

// ========== 统一验证工具函数 ==========
const Validators = {
  // 验证非空字符串
  requireNonEmptyString(value: unknown, fieldName: string): string {
    if (!value || typeof value !== 'string') {
      throw new Error(`${fieldName} 必须是非空字符串`);
    }
    return value;
  },

  // 验证有限数字
  requireFiniteNumber(value: unknown, fieldName: string): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new Error(`${fieldName} 必须是数字`);
    }
    return value;
  },

  // 验证正整数
  requirePositiveInteger(value: unknown, fieldName: string): number {
    const num = this.requireFiniteNumber(value, fieldName);
    if (num <= 0) {
      throw new Error(`${fieldName} 必须是正数字`);
    }
    return num;
  },

  // 验证非负整数
  requireNonNegativeInteger(value: unknown, fieldName: string): number {
    const num = this.requireFiniteNumber(value, fieldName);
    if (num < 0) {
      throw new Error(`${fieldName} 必须是非负数字`);
    }
    return num;
  },

  // 可选正整数验证
  validateOptionalPositiveInteger(value: unknown, fieldName: string): number | undefined {
    if (value === undefined) return undefined;
    return this.requirePositiveInteger(value, fieldName);
  },

  // 验证对象类型
  requireObject(value: unknown, fieldName: string): Record<string, any> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error(`${fieldName} 必须是对象`);
    }
    return value as Record<string, any>;
  },
};

const pluginTools: Tool[] = [];
const pluginHandlers = new Map<string, PluginHandler>();
let pluginsInitialized = false;
let pluginsInitializing: Promise<void> | null = null;

const getPluginDir = () => {
  const envDir = process.env.JENKINS_MCP_PLUGIN_DIR;
  if (envDir && envDir.trim().length > 0) {
    return envDir;
  }
  return path.resolve(process.cwd(), 'plugins');
};

const ensurePluginsLoaded = async () => {
  if (pluginsInitialized) return;
  if (pluginsInitializing) {
    await pluginsInitializing;
    return;
  }
  pluginsInitializing = (async () => {
    try {
      const dir = getPluginDir();
      let entries: string[];
      try {
        entries = await fs.readdir(dir);
      } catch {
        pluginsInitialized = true;
        return;
      }
      for (const name of entries) {
        if (!name.endsWith('.js') && !name.endsWith('.mjs')) continue;
        const fullPath = path.join(dir, name);
        try {
          const url = pathToFileURL(fullPath).href;
          const mod: any = await import(url);
          const tool: Tool | undefined = mod.tool;
          const handle: PluginHandler | undefined = mod.handle;
          if (!tool || typeof tool.name !== 'string' || typeof handle !== 'function') {
            continue;
          }
          const existsBuiltin =
            tool.name === 'list_jenkins_jobs' ||
            tool.name === 'build_jenkins_job' ||
            tool.name === 'get_build_log' ||
            tool.name === 'list_recent_builds' ||
            tool.name === 'get_job_parameters' ||
            tool.name === 'tail_build_log' ||
            tool.name === 'get_queue_item' ||
            tool.name === 'search_builds' ||
            tool.name === 'list_all_pipelines' ||
            tool.name === 'retry_last_failed_build' ||
            tool.name === 'list_nodes_status';
          if (existsBuiltin || pluginHandlers.has(tool.name)) {
            continue;
          }
          pluginTools.push(tool);
          pluginHandlers.set(tool.name, handle);
        } catch {
          continue;
        }
      }
    } finally {
      pluginsInitialized = true;
      pluginsInitializing = null;
    }
  })();
  await pluginsInitializing;
};

const ListJobsTool: Tool = {
  name: 'list_jenkins_jobs',
  description: '列出指定目录下的 Jenkins 目录与作业（不递归）',
  inputSchema: {
    type: 'object',
    properties: {
      folder: {
        type: 'string',
        description: '可选目录路径，例如 "folder/subfolder"，为空则表示根目录',
      },
    },
  },
};

const BuildJobTool: Tool = {
  name: 'build_jenkins_job',
  description: '触发 Jenkins 作业构建（支持普通构建、默认参数或显式参数，可仅提供作业短名）',
  inputSchema: {
    type: 'object',
    properties: {
      jobName: {
        type: 'string',
        description: 'Jenkins 作业全名（包含目录路径，例如 "folder/job"）',
      },
      useDefaults: {
        type: 'boolean',
        description: '是否使用 Jenkins 定义的默认参数填充未显式提供的参数',
      },
      parameters: {
        type: 'object',
        description: '可选构建参数（仅对参数化构建生效）',
        additionalProperties: true,
      },
    },
    required: ['jobName'],
  },
};

const GetBuildLogTool: Tool = {
  name: 'get_build_log',
  description: '获取指定 Jenkins 构建的完整日志文本（支持作业短名）',
  inputSchema: {
    type: 'object',
    properties: {
      jobName: {
        type: 'string',
        description: 'Jenkins 作业全名（包含目录路径，例如 "folder/job"）',
      },
      buildNumber: {
        type: 'number',
        description: '要获取日志的构建号',
      },
    },
    required: ['jobName', 'buildNumber'],
  },
};

const ListRecentBuildsTool: Tool = {
  name: 'list_recent_builds',
  description: '列出某个 Jenkins 作业的最近构建列表（支持作业短名）',
  inputSchema: {
    type: 'object',
    properties: {
      jobName: {
        type: 'string',
        description: 'Jenkins 作业全名（包含目录路径，例如 "folder/job"）',
      },
      limit: {
        type: 'number',
        description: '返回的最大构建数量（默认 10）',
      },
    },
    required: ['jobName'],
  },
};

const GetJobParametersTool: Tool = {
  name: 'get_job_parameters',
  description: '获取 Jenkins 作业的参数定义列表（支持作业短名）',
  inputSchema: {
    type: 'object',
    properties: {
      jobName: {
        type: 'string',
        description: 'Jenkins 作业全名（包含目录路径，例如 "folder/job"）',
      },
    },
    required: ['jobName'],
  },
};

const TailBuildLogTool: Tool = {
  name: 'tail_build_log',
  description: '增量获取 Jenkins 构建日志的一段内容（用于流式查看，支持作业短名）',
  inputSchema: {
    type: 'object',
    properties: {
      jobName: {
        type: 'string',
        description: 'Jenkins 作业全名（包含目录路径，例如 "folder/job"）',
      },
      buildNumber: {
        type: 'number',
        description: '要拉取日志的构建号',
      },
      start: {
        type: 'number',
        description: '起始字节偏移量（首次调用请使用 0）',
      },
    },
    required: ['jobName', 'buildNumber', 'start'],
  },
};

const GetQueueItemTool: Tool = {
  name: 'get_queue_item',
  description: '获取 Jenkins 队列任务的信息',
  inputSchema: {
    type: 'object',
    properties: {
      queueId: {
        type: 'number',
        description: '触发构建时返回的队列 ID',
      },
    },
    required: ['queueId'],
  },
};

const SearchBuildsTool: Tool = {
  name: 'search_builds',
  description: '按时间范围与结果筛选 Jenkins 历史构建（支持作业短名）',
  inputSchema: {
    type: 'object',
    properties: {
      jobName: {
        type: 'string',
        description: 'Jenkins 作业全名（包含目录路径，例如 "folder/job"）',
      },
      fromTimestamp: {
        type: 'number',
        description: '起始时间戳（毫秒，自 Unix Epoch 起，含）',
      },
      toTimestamp: {
        type: 'number',
        description: '结束时间戳（毫秒，自 Unix Epoch 起，含）',
      },
      result: {
        type: 'string',
        description: '按构建结果过滤，例如 SUCCESS、FAILURE、UNSTABLE、ABORTED',
      },
      limit: {
        type: 'number',
        description: '最多检查的构建数量（默认 100）',
      },
    },
    required: ['jobName'],
  },
};

const ListNodesStatusTool: Tool = {
  name: 'list_nodes_status',
  description: '列出 Jenkins 节点的在线状态与执行器信息',
  inputSchema: {
    type: 'object',
    properties: {},
  },
};

const MAX_PIPELINES = 1000;

const ListAllPipelinesTool: Tool = {
  name: 'list_all_pipelines',
  description: '递归列出所有 Jenkins 目录与流水线作业（可从指定目录开始）',
  inputSchema: {
    type: 'object',
    properties: {
      folder: {
        type: 'string',
        description: '可选起始目录路径，例如 "folder/subfolder"，为空表示从根目录开始',
      },
    },
  },
};

const RetryLastFailedBuildTool: Tool = {
  name: 'retry_last_failed_build',
  description: '对指定 Jenkins 作业最近一次失败构建进行快速重试并复用原参数（支持作业短名）',
  inputSchema: {
    type: 'object',
    properties: {
      jobName: {
        type: 'string',
        description: 'Jenkins 作业全名（包含目录路径，例如 "folder/job"）',
      },
    },
    required: ['jobName'],
  },
};


// ========== 公共辅助函数 ==========

// 分类 Jenkins 项目项
const categorizeItems = (items: JenkinsItem[]) => {
  const folders: JenkinsItem[] = [];
  const pipelines: JenkinsItem[] = [];
  const others: JenkinsItem[] = [];
  for (const item of items) {
    if (item.type === 'folder') folders.push(item);
    else if (item.type === 'pipeline') pipelines.push(item);
    else others.push(item);
  }
  return { folders, pipelines, others };
};

// 生成项目列表文本
const generateItemListText = (items: JenkinsItem[], prefix: string = '-') => {
  if (items.length === 0) {
    return `- 无`;
  }
  return items.map((item) => {
    const mark = item.isParameterized ? ' [参数化]' : '';
    return `${prefix} ${item.displayName}  (${item.fullName ?? item.name})${mark}`;
  }).join('\n');
};

// 统一返回格式
const createTextResponse = (text: string) => {
  return {
    content: [
      {
        type: 'text',
        text,
      },
    ],
  };
};

// 统一返回 JSON 格式
const createJsonResponse = (data: any) => {
  return createTextResponse(JSON.stringify(data, null, 2));
};

const RESOLVE_CACHE_TTL_MS = 30000;
const RESOLVE_MAX_JOBS = 2000;
const resolveCache = new Map<string, { matches: JenkinsItem[]; createdAt: number }>();

const listAllJobsRecursive = async (folder?: string): Promise<JenkinsItem[]> => {
  const visited = new Set<string>();
  const jobs: JenkinsItem[] = [];
  const walk = async (f?: string) => {
    const key = f || '/';
    if (visited.has(key)) return;
    if (jobs.length >= RESOLVE_MAX_JOBS) return;
    visited.add(key);
    const items = await jenkinsClient.listJobs(f);
    for (const item of items) {
      if (jobs.length >= RESOLVE_MAX_JOBS) break;
      if (item.type === 'folder') continue;
      jobs.push(item);
    }
    const folders = items.filter((i) => i.type === 'folder');
    for (const folderItem of folders) {
      if (jobs.length >= RESOLVE_MAX_JOBS) break;
      await walk(folderItem.fullName ?? folderItem.name);
    }
  };
  await walk(folder);
  return jobs;
};

const resolveJobName = async (jobName: string): Promise<string> => {
  const normalized = jobName.trim();
  if (normalized.includes('/')) return normalized;
  const key = normalized.toLowerCase();
  const now = Date.now();
  const cached = resolveCache.get(key);
  if (cached && now - cached.createdAt < RESOLVE_CACHE_TTL_MS) {
    const matches = cached.matches;
    if (matches.length === 1) return matches[0].fullName ?? matches[0].name;
    if (matches.length > 1) {
      throw new Error(`作业名 ${normalized} 存在多个匹配: ${matches.map(m => m.fullName ?? m.name).join(', ')}`);
    }
  }
  const items = await listAllJobsRecursive();
  const matches = items.filter((item) => {
    const shortName = item.name || '';
    const displayName = item.displayName || '';
    const fullName = item.fullName || '';
    return (
      shortName.toLowerCase() === key ||
      displayName.toLowerCase() === key ||
      fullName.toLowerCase() === key
    );
  });
  resolveCache.set(key, { matches, createdAt: now });
  if (matches.length === 1) return matches[0].fullName ?? matches[0].name;
  if (matches.length > 1) {
    throw new Error(`作业名 ${normalized} 存在多个匹配: ${matches.map(m => m.fullName ?? m.name).join(', ')}`);
  }
  throw new Error(`未找到作业 ${normalized}，请使用完整路径或检查作业名`);
};

export const listAllTools = async () => {
  await ensurePluginsLoaded();
  return [
    ListJobsTool,
    ListAllPipelinesTool,
    BuildJobTool,
    GetBuildLogTool,
    ListRecentBuildsTool,
    GetJobParametersTool,
    TailBuildLogTool,
    GetQueueItemTool,
    SearchBuildsTool,
    RetryLastFailedBuildTool,
    ListNodesStatusTool,
    ...pluginTools,
  ];
};

export const callToolDirect = async (name: string, args: any) => {
  try {
    await ensurePluginsLoaded();
    switch (name) {
      case 'list_jenkins_jobs': {
        const folder = args?.folder as string | undefined;
        const items = await jenkinsClient.listJobs(folder);
        const { folders, pipelines, others } = categorizeItems(items);

        const lines: string[] = [];
        lines.push(`目录: ${folder ?? '/'}`);
        lines.push('');

        lines.push(`目录 (${folders.length}):`);
        lines.push(generateItemListText(folders));
        lines.push('');

        lines.push(`流水线 (${pipelines.length}):`);
        lines.push(generateItemListText(pipelines));
        lines.push('');

        if (others.length > 0) {
          lines.push(`其他作业 (${others.length}):`);
          lines.push(generateItemListText(others));
          lines.push('');
        }

        return {
          content: [
            {
              type: 'text',
              text: lines.join('\n'),
            },
          ],
        };
      }

      case 'list_all_pipelines': {
        const folder = args?.folder as string | undefined;
        const visited = new Set<string>();
        const pipelines: any[] = [];
        const folders: any[] = [];

        const walk = async (f?: string) => {
          const key = f || '/';
          if (pipelines.length >= MAX_PIPELINES) return;
          if (visited.has(key)) return;
          visited.add(key);
          const items = await jenkinsClient.listJobs(f);
          const { folders: currentFolders, pipelines: currentPipelines } = categorizeItems(items);
          folders.push(...currentFolders);
          for (const p of currentPipelines) {
            if (pipelines.length >= MAX_PIPELINES) break;
            pipelines.push(p);
          }
          for (const sf of currentFolders) {
            if (pipelines.length >= MAX_PIPELINES) break;
            await walk(sf.fullName ?? sf.name);
          }
        };

        await walk(folder);

        const lines: string[] = [];
        lines.push(`起始目录: ${folder ?? '/'}`);
        lines.push('');

        lines.push(`所有目录 (${folders.length}):`);
        lines.push(generateItemListText(folders));
        lines.push('');

        lines.push(`所有流水线 (${pipelines.length}):`);
        if (pipelines.length === 0) {
          lines.push(`- 无`);
        } else {
          lines.push(pipelines.map((p, idx) => {
            const mark = p.isParameterized ? ' [参数化]' : '';
            return `${idx + 1}. ${p.displayName}  (${p.fullName ?? p.name})${mark}`;
          }).join('\n'));
        }

        if (pipelines.length >= MAX_PIPELINES) {
          lines.push('');
          lines.push(`注意: 流水线数量已达到上限 ${MAX_PIPELINES}，输出已截断`);
        }

        return {
          content: [
            {
              type: 'text',
              text: lines.join('\n'),
            },
          ],
        };
      }

      case 'build_jenkins_job': {
        const { jobName, useDefaults, parameters } = (args ?? {}) as {
          jobName: string;
          useDefaults?: boolean;
          parameters?: Record<string, any>;
        };
        Validators.requireNonEmptyString(jobName, 'jobName');
        const resolvedJobName = await resolveJobName(jobName);
        if (parameters !== undefined) {
          Validators.requireObject(parameters, 'parameters');
        }

        let finalParameters: Record<string, any> | undefined = undefined;

        if (useDefaults) {
          const defs = await jenkinsClient.getJobParameters(resolvedJobName);
          const merged: Record<string, any> = {};
          const userParams = parameters ?? {};

          for (const def of defs) {
            const name = def.name;
            if (Object.prototype.hasOwnProperty.call(userParams, name)) {
              merged[name] = (userParams as Record<string, any>)[name];
              continue;
            }
            if (def.defaultValue !== undefined) {
              merged[name] = def.defaultValue;
              continue;
            }
            if (def.required) {
              throw new Error(`缺少必填参数: ${name}`);
            }
          }

          for (const [key, value] of Object.entries(userParams)) {
            if (!Object.prototype.hasOwnProperty.call(merged, key)) {
              merged[key] = value;
            }
          }

          finalParameters = Object.keys(merged).length > 0 ? merged : undefined;
        } else {
          const hasUserParams = parameters && Object.keys(parameters).length > 0;
          if (hasUserParams) {
            const defs = await jenkinsClient.getJobParameters(resolvedJobName);
            if (Array.isArray(defs) && defs.length > 0) {
              const allowed = new Set(defs.map((d) => d.name));
              const keys = Object.keys(parameters as Record<string, any>);
              const unknown = keys.filter((k) => !allowed.has(k));
              if (unknown.length > 0) {
                throw new Error(`Unknown parameters: ${unknown.join(', ')}`);
              }
              const missingRequired = defs.filter((d) => d.required && !keys.includes(d.name));
              if (missingRequired.length > 0) {
                throw new Error(
                  `Missing required parameters: ${missingRequired.map((d) => d.name).join(', ')}`
                );
              }
              const filtered: Record<string, any> = {};
              keys.forEach((k) => {
                if (allowed.has(k)) {
                  filtered[k] = (parameters as Record<string, any>)[k];
                }
              });
              finalParameters = filtered;
            } else {
              throw new Error('Job has no parameter definitions but parameters were provided');
            }
          } else {
            finalParameters = undefined;
          }
        }

        const buildResult = await jenkinsClient.buildJob(resolvedJobName, finalParameters);
        return createJsonResponse(buildResult);
      }

      case 'get_build_log': {
        const { jobName, buildNumber } = (args ?? {}) as {
          jobName: string;
          buildNumber: number;
        };
        Validators.requireNonEmptyString(jobName, 'jobName');
        Validators.requireFiniteNumber(buildNumber, 'buildNumber');
        const resolvedJobName = await resolveJobName(jobName);
        const log = await jenkinsClient.getBuildLog(resolvedJobName, buildNumber);
        return createTextResponse(log);
      }

      case 'list_recent_builds': {
        const { jobName, limit } = (args ?? {}) as {
          jobName: string;
          limit?: number;
        };
        Validators.requireNonEmptyString(jobName, 'jobName');
        const limitNum = Validators.validateOptionalPositiveInteger(limit, 'limit');
        const resolvedJobName = await resolveJobName(jobName);
        const builds = await jenkinsClient.getRecentBuilds(resolvedJobName, limitNum ?? 10);
        return createJsonResponse(builds);
      }

      case 'get_job_parameters': {
        const { jobName } = (args ?? {}) as { jobName: string };
        Validators.requireNonEmptyString(jobName, 'jobName');
        const resolvedJobName = await resolveJobName(jobName);
        const params = await jenkinsClient.getJobParameters(resolvedJobName);
        return createJsonResponse(params);
      }

      case 'retry_last_failed_build': {
        const { jobName } = (args ?? {}) as { jobName: string };
        Validators.requireNonEmptyString(jobName, 'jobName');
        const resolvedJobName = await resolveJobName(jobName);
        const failedBuilds = await jenkinsClient.searchBuilds(resolvedJobName, {
          result: 'FAILURE',
          limit: 100,
        });
        if (!failedBuilds.length) {
          return createTextResponse(`未找到作业 ${resolvedJobName} 的失败构建`);
        }
        const lastFailed = failedBuilds[0];
        const parameters = await jenkinsClient.getBuildParameters(resolvedJobName, lastFailed.number);
        const retryResult = await jenkinsClient.buildJob(
          resolvedJobName,
          Object.keys(parameters).length ? parameters : undefined
        );
        const payload = {
          jobName: resolvedJobName,
          originalBuildNumber: lastFailed.number,
          originalResult: lastFailed.result,
          parameters,
          retry: retryResult,
        };
        return createJsonResponse(payload);
      }

      case 'list_nodes_status': {
        const nodes = await jenkinsClient.listNodesStatus();
        return createJsonResponse(nodes);
      }

      case 'tail_build_log': {
        const { jobName, buildNumber, start } = (args ?? {}) as {
          jobName: string;
          buildNumber: number;
          start: number;
        };
        Validators.requireNonEmptyString(jobName, 'jobName');
        Validators.requireFiniteNumber(buildNumber, 'buildNumber');
        Validators.requireNonNegativeInteger(start, 'start');
        const resolvedJobName = await resolveJobName(jobName);
        const chunk = await jenkinsClient.getProgressiveLog(resolvedJobName, buildNumber, start);
        return createJsonResponse(chunk);
      }

      case 'get_queue_item': {
        const { queueId } = (args ?? {}) as { queueId: number };
        Validators.requirePositiveInteger(queueId, 'queueId');
        const item = await jenkinsClient.getQueueItem(queueId);
        return createJsonResponse(item);
      }

      case 'search_builds': {
        const { jobName, fromTimestamp, toTimestamp, result, limit } = (args ?? {}) as {
          jobName: string;
          fromTimestamp?: number;
          toTimestamp?: number;
          result?: string;
          limit?: number;
        };
        Validators.requireNonEmptyString(jobName, 'jobName');
        const resolvedJobName = await resolveJobName(jobName);

        const from = fromTimestamp !== undefined ? Validators.requireFiniteNumber(fromTimestamp, 'fromTimestamp') : undefined;
        const to = toTimestamp !== undefined ? Validators.requireFiniteNumber(toTimestamp, 'toTimestamp') : undefined;
        const resultFilter = result !== undefined && typeof result === 'string' ? result : undefined;
        const limitNum = Validators.validateOptionalPositiveInteger(limit, 'limit');

        const builds = await jenkinsClient.searchBuilds(resolvedJobName, {
          fromTimestamp: from,
          toTimestamp: to,
          result: resultFilter,
          limit: limitNum,
        });
        return createJsonResponse(builds);
      }

      default:
        if (pluginHandlers.has(name)) {
          const handler = pluginHandlers.get(name);
          if (!handler) {
            throw new Error(`插件工具未就绪: ${name}`);
          }
          const result = await handler(jenkinsClient, args ?? {});
          return result;
        }
        throw new Error(`Unknown tool: ${name}`);
    }
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error occurred';
    return {
      content: [
        {
          type: 'text',
          text: `Error: ${errorMessage}`,
        },
      ],
      isError: true,
    };
  }
};

mcpServer.setRequestHandler(ListToolsRequestSchema, async () => {
  const tools = await listAllTools();
  return {
    tools,
  };
});

mcpServer.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;
  return callToolDirect(name, args);
});

