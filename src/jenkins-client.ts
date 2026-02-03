import axios, { AxiosInstance, AxiosError } from 'axios';
import dotenv from 'dotenv';
import { fileURLToPath } from 'url';
import path from 'path';

// 优先加载运行环境中的 .env，其次尝试加载项目根目录的 .env
try {
  dotenv.config();
  const __filename = fileURLToPath(import.meta.url);
  const __dirname = path.dirname(__filename);
  const projectEnvPath = path.resolve(__dirname, '../.env');
  dotenv.config({ path: projectEnvPath });
} catch {
  // 如果 .env 加载失败，不中断程序，后续仍可以依赖进程环境变量
}

export type JenkinsItemType = 'folder' | 'pipeline' | 'job';

export interface JenkinsItem {
  name: string;
  fullName?: string;
  displayName: string;
  url: string;
  color?: string;
  type: JenkinsItemType;
   isParameterized?: boolean;
   parameterNames?: string[];
}

export interface BuildResult {
  buildNumber: number;
  buildUrl: string;
  status: string;
  queueId?: number;
}

export interface BuildInfo {
  number: number;
  url: string;
  result?: string;
  timestamp?: number;
  duration?: number;
  building?: boolean;
  triggeredBy?: string;
}

export interface JobHealthSummary {
  jobName: string;
  windowSize: number;
  total: number;
  successCount: number;
  failureCount: number;
  unstableCount: number;
  abortedCount: number;
  runningCount: number;
  successRate: number;
  averageDurationMs: number | null;
  maxDurationMs: number | null;
  minDurationMs: number | null;
  lastResult?: string;
  lastTimestamp?: number;
}

export interface JobParameterDefinition {
  name: string;
  type: string;
  description?: string;
  defaultValue?: any;
  choices?: string[];
  required?: boolean;
}

export interface NodeStatus {
  name: string;
  displayName: string;
  offline: boolean;
  temporarilyOffline?: boolean;
  numExecutors?: number;
  idleExecutors?: number;
  totalExecutors?: number;
  labels?: string[];
  offlineCauseReason?: string;
}

export class JenkinsClient {
  private client: AxiosInstance;
  private baseUrl: string;
  private username: string;
  private apiToken: string;
  // Crumb 缓存（5分钟有效期）
  private crumbCache: { crumb: string; crumbRequestField: string; expiresAt: number } | null = null;
  private static readonly CRUMB_CACHE_TTL = 5 * 60 * 1000; // 5分钟

  constructor() {
    // 读取 Jenkins 基础配置信息，如果缺失则给出清晰警告
    this.baseUrl = process.env.JENKINS_URL || 'http://localhost:8080';
    this.username = process.env.JENKINS_USERNAME || '';
    this.apiToken = process.env.JENKINS_API_TOKEN || '';

    this.client = axios.create({
      baseURL: this.baseUrl,
      auth: this.username && this.apiToken ? {
        username: this.username,
        password: this.apiToken,
      } : undefined,
      headers: {
        'Content-Type': 'application/json',
      },
    });

    if (!this.username || !this.apiToken) {
      console.warn('Jenkins credentials not configured. Please set JENKINS_USERNAME and JENKINS_API_TOKEN environment variables.');
    }
  }

  // 允许动态更新配置并重新实例化 axios client
  updateConfig(config: { baseUrl?: string; username?: string; apiToken?: string }) {
    if (config.baseUrl) this.baseUrl = config.baseUrl;
    if (config.username) this.username = config.username;
    if (config.apiToken) this.apiToken = config.apiToken;

    this.client = axios.create({
      baseURL: this.baseUrl,
      auth: this.username && this.apiToken ? {
        username: this.username,
        password: this.apiToken,
      } : undefined,
      headers: {
        'Content-Type': 'application/json',
      },
    });
  }

  getConfig() {
    return {
      baseUrl: this.baseUrl,
      username: this.username,
      apiToken: this.apiToken ? '********' : '', // 隐藏 token
    };
  }

  // 统一封装 Axios 异常，保证对上游暴露的是稳定的 Error 消息
  private toFriendlyAxiosError(action: string, error: unknown): Error {
    if (axios.isAxiosError(error)) {
      const axiosError = error as AxiosError<any>;
      const backendMessage = axiosError.response?.data?.message;
      const message = backendMessage || axiosError.message || 'Unknown axios error';
      return new Error(`${action}: ${message}`);
    }
    if (error instanceof Error) {
      return new Error(`${action}: ${error.message}`);
    }
    return new Error(`${action}: Unknown error`);
  }

  // 将 Jenkins 目录路径转换成 /job/a/job/b 这种后端需要的形式，并做健壮性处理
  private encodeFolderPath(folder?: string): string {
    if (!folder) return '';
    const parts = folder
      .split('/')
      .map((p) => p.trim())
      .filter((p) => p.length > 0);
    if (parts.length === 0) return '';
    const normalized = parts.join('/');
    return `/job/${normalized.replace(/\//g, '/job/')}`;
  }

  // 将 jobName 规范化为 a/job/b 这种形式，避免用户传入带多余斜杠时拼出非法 URL
  private encodeJobName(jobName: string): string {
    const trimmedName = (jobName ?? '').trim();
    if (!trimmedName) {
      throw new Error('jobName 必须是非空字符串');
    }
    const parts = trimmedName
      .split('/')
      .map((segment) => segment.trim())
      .filter((segment) => segment.length > 0);
    if (parts.length === 0) {
      throw new Error('jobName 解析为空，请检查输入');
    }
    return parts.join('/job/');
  }

  // 根据 Jenkins 返回的 _class 字段，推断当前条目是目录、流水线还是普通 Job
  private classifyType(jobClass: string): JenkinsItemType {
    if (jobClass?.includes('folder.Folder')) return 'folder';
    if (jobClass?.includes('workflow.job.WorkflowJob')) return 'pipeline';
    return 'job';
  }

  // 统一排序逻辑
  private sortItems(items: JenkinsItem[]): void {
    items.sort((a, b) => {
      const sa = (a.displayName || a.fullName || a.name || '').toLowerCase();
      const sb = (b.displayName || b.fullName || b.name || '').toLowerCase();
      return sa.localeCompare(sb, 'zh-Hans', { numeric: true, sensitivity: 'base' });
    });
  }

  // 回退用的精简版列表接口：只取基础字段，避免复杂字段导致请求失败
  private async listJobsBasic(folder?: string): Promise<JenkinsItem[]> {
    const base = this.encodeFolderPath(folder);
    const url = `${base}/api/json?tree=jobs[name,fullName,displayName,url,color,_class]`;
    try {
      const response = await this.client.get(url);
      const rawJobs = Array.isArray(response.data?.jobs) ? response.data.jobs : [];
      const items: JenkinsItem[] = rawJobs.map((job: any) => {
        const type = this.classifyType(job._class || '');
        return {
          name: job.name || '',
          fullName: job.fullName || job.name || '',
          displayName: job.displayName || job.name || '',
          url: job.url || '',
          color: job.color,
          type,
        } as JenkinsItem;
      });
      this.sortItems(items);
      return items;
    } catch (error) {
      throw this.toFriendlyAxiosError('Failed to list Jenkins jobs (basic)', error);
    }
  }

  async listJobs(folder?: string): Promise<JenkinsItem[]> {
    try {
      const base = this.encodeFolderPath(folder);
      const url = `${base}/api/json?tree=jobs[name,fullName,displayName,url,color,_class,property[parameterDefinitions[name]]]`;

      const response = await this.client.get(url);
      const rawJobs = Array.isArray(response.data?.jobs) ? response.data.jobs : [];

      const items: JenkinsItem[] = rawJobs.map((job: any) => {
        const type = this.classifyType(job._class || '');
        const properties = Array.isArray(job.property) ? job.property : [];
        const parameterNames: string[] = [];
        let hasParams = false;
        for (const property of properties) {
          if (Array.isArray(property?.parameterDefinitions) && property.parameterDefinitions.length > 0) {
            hasParams = true;
            property.parameterDefinitions.forEach((definition: any) => {
              if (definition?.name) {
                parameterNames.push(definition.name);
              }
            });
            break;
          }
        }
        return {
          name: job.name || '',
          fullName: job.fullName || job.name || '',
          displayName: job.displayName || job.name || '',
          url: job.url || '',
          color: job.color,
          type,
          isParameterized: hasParams,
          parameterNames: hasParams ? parameterNames : undefined,
        } as JenkinsItem;
      });
      this.sortItems(items);
      return items;
    } catch (error) {
      try {
        console.warn('Advanced listJobs failed, falling back to basic list:', error);
        return await this.listJobsBasic(folder);
      } catch (inner) {
        throw this.toFriendlyAxiosError('Failed to list Jenkins jobs', inner);
      }
    }
  }

  async getRecentBuilds(jobName: string, limit = 10): Promise<BuildInfo[]> {
    try {
      if (!Number.isFinite(limit) || limit <= 0) {
        throw new Error('limit 必须是正整数');
      }
      const encodedJobName = this.encodeJobName(jobName);
      const response = await this.client.get(
        `/job/${encodedJobName}/api/json?tree=builds[number,url,result,timestamp,duration,building,actions[*]]`
      );
      const rawBuilds = Array.isArray(response.data?.builds) ? response.data.builds : [];

      // 从 Jenkins 的 actions 字段中提取触发人信息（如果有的话）
      const mapTriggeredBy = (actions: any[]): string | undefined => {
        if (!actions) return undefined;
        for (const action of actions) {
          if (action && action.causes && Array.isArray(action.causes) && action.causes.length > 0) {
            const cause = action.causes[0];
            if (cause?.userName) return cause.userName;
            if (cause?.userId) return cause.userId;
          }
        }
        return undefined;
      };

      const mappedBuilds = rawBuilds.map((build: any) => ({
        number: build.number,
        url: build.url,
        result: build.result,
        timestamp: build.timestamp,
        duration: build.duration,
        building: build.building,
        triggeredBy: mapTriggeredBy(build.actions || []),
      })) as BuildInfo[];

      return mappedBuilds.slice(0, limit);
    } catch (error) {
      throw this.toFriendlyAxiosError(`Failed to get builds for ${jobName}`, error);
    }
  }

  async searchBuilds(jobName: string, options: { fromTimestamp?: number; toTimestamp?: number; result?: string; limit?: number }): Promise<BuildInfo[]> {
    const { fromTimestamp, toTimestamp, result, limit } = options || {};
    const max = limit && limit > 0 ? limit : 100;
    const all = await this.getRecentBuilds(jobName, max);
    return all.filter(b => {
      if (typeof fromTimestamp === 'number' && typeof b.timestamp === 'number' && b.timestamp < fromTimestamp) return false;
      if (typeof toTimestamp === 'number' && typeof b.timestamp === 'number' && b.timestamp > toTimestamp) return false;
      if (result && b.result && b.result !== result) return false;
      return true;
    });
  }

  async getJobHealthSummary(jobName: string, windowSize = 20): Promise<JobHealthSummary> {
    if (!Number.isFinite(windowSize) || windowSize <= 0) {
      throw new Error('windowSize 必须是正整数');
    }
    const builds = await this.getRecentBuilds(jobName, windowSize);
    const total = builds.length;
    let successCount = 0;
    let failureCount = 0;
    let unstableCount = 0;
    let abortedCount = 0;
    let runningCount = 0;
    let sumDuration = 0;
    let maxDuration: number | null = null;
    let minDuration: number | null = null;
    builds.forEach(b => {
      const r = b.result || (b.building ? 'RUNNING' : undefined);
      if (r === 'SUCCESS') successCount++;
      else if (r === 'FAILURE') failureCount++;
      else if (r === 'UNSTABLE') unstableCount++;
      else if (r === 'ABORTED') abortedCount++;
      else if (r === 'RUNNING') runningCount++;
      if (typeof b.duration === 'number') {
        sumDuration += b.duration;
        if (maxDuration === null || b.duration > maxDuration) maxDuration = b.duration;
        if (minDuration === null || b.duration < minDuration) minDuration = b.duration;
      }
    });
    const averageDurationMs = total > 0 && sumDuration > 0 ? Math.round(sumDuration / total) : null;
    const successRate = total > 0 ? successCount / total : 0;
    const last = builds[0];
    return {
      jobName,
      windowSize,
      total,
      successCount,
      failureCount,
      unstableCount,
      abortedCount,
      runningCount,
      successRate,
      averageDurationMs,
      maxDurationMs: maxDuration,
      minDurationMs: minDuration,
      lastResult: last?.result,
      lastTimestamp: last?.timestamp,
    };
  }

  async getBuildParameters(jobName: string, buildNumber: number): Promise<Record<string, any>> {
    try {
      if (!Number.isFinite(buildNumber) || buildNumber <= 0) {
        throw new Error('buildNumber 必须是正整数');
      }
      const encodedJobName = this.encodeJobName(jobName);
      const response = await this.client.get(
        `/job/${encodedJobName}/${buildNumber}/api/json?tree=actions[parameters[name,value]]`
      );
      const actions = Array.isArray(response.data?.actions) ? response.data.actions : [];
      const params: Record<string, any> = {};
      for (const action of actions) {
        const parameters = Array.isArray((action as any).parameters) ? (action as any).parameters : [];
        for (const p of parameters) {
          if (p && typeof p.name === 'string') {
            params[p.name] = (p as any).value;
          }
        }
      }
      return params;
    } catch (error) {
      throw this.toFriendlyAxiosError(
        `Failed to get parameters for ${jobName} #${buildNumber}`,
        error
      );
    }
  }

  async getProgressiveLog(jobName: string, buildNumber: number, start: number): Promise<{ text: string; size: number; more: boolean }> {
    try {
      if (!Number.isFinite(buildNumber) || buildNumber <= 0) {
        throw new Error('buildNumber 必须是正整数');
      }
      if (!Number.isFinite(start) || start < 0) {
        throw new Error('start 必须是非负整数');
      }
      const encodedJobName = this.encodeJobName(jobName);
      const response = await this.client.get(`/job/${encodedJobName}/${buildNumber}/logText/progressiveText`, {
        params: { start },
        responseType: 'text',
      });
      const sizeHeader = response.headers['x-text-size'] || response.headers['X-Text-Size'];
      const moreHeader = response.headers['x-more-content'] || response.headers['X-More-Content'];
      const size = typeof sizeHeader === 'string' ? parseInt(sizeHeader, 10) : Number(sizeHeader || 0);
      const more = String(moreHeader || '').toLowerCase() === 'true';
      return { text: response.data || '', size, more };
    } catch (error) {
      throw this.toFriendlyAxiosError(`Failed progressive log for ${jobName} #${buildNumber}`, error);
    }
  }

  // 从响应头中提取队列 ID
  private extractQueueId(response: { headers?: Record<string, unknown> }): number | undefined {
    const locationHeader = response.headers?.location as string | undefined;
    if (locationHeader) {
      const queueMatch = locationHeader.match(/queue\/item\/(\d+)/);
      if (queueMatch) {
        return parseInt(queueMatch[1], 10);
      }
    }
    return undefined;
  }

  // 统一的构建结果创建
  private createBuildResult(queueId?: number): BuildResult {
    return {
      buildNumber: -1,
      buildUrl: '',
      status: 'QUEUED',
      queueId,
    };
  }

  async buildJob(jobName: string, parameters?: Record<string, any>): Promise<BuildResult> {
    try {
      const encodedJobName = this.encodeJobName(jobName);
      const crumbData = await this.getCrumb();

      let url: string;
      if (parameters && Object.keys(parameters).length > 0) {
        const params = new URLSearchParams();
        Object.entries(parameters).forEach(([key, value]) => {
          params.append(key, String(value));
        });
        url = `/job/${encodedJobName}/buildWithParameters?${params.toString()}`;
      } else {
        url = `/job/${encodedJobName}/build`;
      }

      const response = await this.client.post(url, {}, {
        headers: crumbData ? {
          [crumbData.crumbRequestField]: crumbData.crumb
        } : {}
      });

      const queueId = this.extractQueueId(response);
      return this.createBuildResult(queueId);
    } catch (error) {
      throw this.toFriendlyAxiosError(`Failed to build job ${jobName}`, error);
    }
  }

  async getBuildLog(jobName: string, buildNumber: number): Promise<string> {
    try {
      if (!Number.isFinite(buildNumber) || buildNumber <= 0) {
        throw new Error('buildNumber 必须是正整数');
      }
      const encodedJobName = this.encodeJobName(jobName);
      const response = await this.client.get(`/job/${encodedJobName}/${buildNumber}/consoleText`);
      return response.data;
    } catch (error) {
      throw this.toFriendlyAxiosError(`Failed to get build log for ${jobName} #${buildNumber}`, error);
    }
  }

  async getJobParameters(jobName: string): Promise<JobParameterDefinition[]> {
    try {
      const encodedJobName = this.encodeJobName(jobName);
      const response = await this.client.get(
        `/job/${encodedJobName}/api/json?tree=property[parameterDefinitions[name,description,defaultParameterValue[value],type,choices[*]]]`
      );
      const props = Array.isArray(response.data?.property) ? response.data.property : [];
      let definitions: any[] = [];
      for (const property of props) {
        if (Array.isArray(property?.parameterDefinitions) && property.parameterDefinitions.length > 0) {
          definitions = property.parameterDefinitions;
          break;
        }
      }
      return definitions.map((definition: any) => ({
        name: definition.name,
        type: definition.type || '',
        description: definition.description || '',
        defaultValue: definition.defaultParameterValue ? definition.defaultParameterValue.value : undefined,
        choices: Array.isArray(definition.choices) ? definition.choices : undefined,
        required: !(definition.defaultParameterValue && definition.defaultParameterValue.value !== undefined),
      }));
    } catch (error) {
      throw this.toFriendlyAxiosError(`Failed to get parameters for ${jobName}`, error);
    }
  }

  private async getCrumb(): Promise<{ crumb: string; crumbRequestField: string } | null> {
    // 检查缓存是否有效
    const now = Date.now();
    if (this.crumbCache && now < this.crumbCache.expiresAt) {
      return {
        crumb: this.crumbCache.crumb,
        crumbRequestField: this.crumbCache.crumbRequestField,
      };
    }

    // 缓存失效或不存在，重新获取
    try {
      const response = await this.client.get('/crumbIssuer/api/json');
      this.crumbCache = {
        crumb: response.data.crumb,
        crumbRequestField: response.data.crumbRequestField,
        expiresAt: now + JenkinsClient.CRUMB_CACHE_TTL,
      };
      return {
        crumb: this.crumbCache.crumb,
        crumbRequestField: this.crumbCache.crumbRequestField,
      };
    } catch (error) {
      console.warn('Could not get CSRF crumb, proceeding without it:', error);
      return null;
    }
  }

  async getQueueItem(queueId: number): Promise<any> {
    try {
      if (!Number.isFinite(queueId) || queueId <= 0) {
        throw new Error('queueId 必须是正整数');
      }
      const response = await this.client.get(`/queue/item/${queueId}/api/json`);
      return response.data;
    } catch (error) {
      throw this.toFriendlyAxiosError(`Failed to get queue item ${queueId}`, error);
    }
  }

  async setJobEnabled(jobName: string, enabled: boolean): Promise<void> {
    const encodedJobName = this.encodeJobName(jobName);
    const crumbData = await this.getCrumb();
    const path = enabled ? `/job/${encodedJobName}/enable` : `/job/${encodedJobName}/disable`;
    await this.client.post(
      path,
      {},
      {
        headers: crumbData ? {
          [crumbData.crumbRequestField]: crumbData.crumb,
        } : {},
      }
    );
  }

  async stopBuild(jobName: string, buildNumber: number): Promise<void> {
    if (!Number.isFinite(buildNumber) || buildNumber <= 0) {
      throw new Error('buildNumber 必须是正整数');
    }
    const encodedJobName = this.encodeJobName(jobName);
    const crumbData = await this.getCrumb();
    await this.client.post(
      `/job/${encodedJobName}/${buildNumber}/stop`,
      {},
      {
        headers: crumbData ? {
          [crumbData.crumbRequestField]: crumbData.crumb,
        } : {},
      }
    );
  }

  async getJobConfigXml(jobName: string): Promise<string> {
    const encodedJobName = this.encodeJobName(jobName);
    try {
      const response = await this.client.get(`/job/${encodedJobName}/config.xml`, {
        responseType: 'text',
        headers: {
          Accept: 'application/xml,text/xml',
        },
      });
      return response.data as string;
    } catch (error) {
      throw this.toFriendlyAxiosError(`Failed to get config.xml for ${jobName}`, error);
    }
  }

  async listNodesStatus(): Promise<NodeStatus[]> {
    try {
      const response = await this.client.get(
        '/computer/api/json?tree=computer[displayName,offline,temporarilyOffline,numExecutors,idleExecutors,offlineCauseReason,assignedLabels[name]]'
      );
      const computers = Array.isArray(response.data?.computer) ? response.data.computer : [];
      return computers.map((c: any) => {
        const labels = Array.isArray(c.assignedLabels)
          ? c.assignedLabels
              .map((l: any) => (typeof l?.name === 'string' ? l.name : undefined))
              .filter((v: any) => typeof v === 'string')
          : [];
        const numExecutors =
          typeof c.numExecutors === 'number' && Number.isFinite(c.numExecutors)
            ? c.numExecutors
            : undefined;
        const idleExecutors =
          typeof c.idleExecutors === 'number' && Number.isFinite(c.idleExecutors)
            ? c.idleExecutors
            : undefined;
        const totalExecutors =
          typeof c.numExecutors === 'number' && Number.isFinite(c.numExecutors)
            ? c.numExecutors
            : undefined;
        return {
          name: typeof c.displayName === 'string' ? c.displayName : '',
          displayName: typeof c.displayName === 'string' ? c.displayName : '',
          offline: !!c.offline,
          temporarilyOffline: !!c.temporarilyOffline,
          numExecutors,
          idleExecutors,
          totalExecutors,
          labels,
          offlineCauseReason:
            typeof c.offlineCauseReason === 'string' ? c.offlineCauseReason : undefined,
        } as NodeStatus;
      });
    } catch (error) {
      throw this.toFriendlyAxiosError('Failed to list Jenkins nodes status', error);
    }
  }

  async ping(): Promise<{ ok: boolean; status: number; url: string; message?: string }> {
    try {
      const response = await this.client.get('/api/json?tree=mode,quietingDown', {
        timeout: 5000,
      });
      return {
        ok: response.status >= 200 && response.status < 300,
        status: response.status,
        url: this.baseUrl,
        message: undefined,
      };
    } catch (error) {
      if (axios.isAxiosError(error)) {
        const status = typeof error.response?.status === 'number' ? error.response.status : 0;
        const message =
          typeof error.response?.data?.message === 'string'
            ? error.response.data.message
            : error.message;
        return {
          ok: false,
          status,
          url: this.baseUrl,
          message,
        };
      }
      const message = error instanceof Error ? error.message : 'Unknown error';
      return {
        ok: false,
        status: 0,
        url: this.baseUrl,
        message,
      };
    }
  }
}
