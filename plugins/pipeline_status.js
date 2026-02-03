export const tool = {
  name: 'get_pipeline_status',
  description: '查看指定 Jenkins 流水线最近一次构建的状态和健康摘要',
  inputSchema: {
    type: 'object',
    properties: {
      jobName: {
        type: 'string',
        description: '流水线作业全名，例如 "folder/my-pipeline"',
      },
      windowSize: {
        type: 'number',
        description: '统计最近多少次构建的健康度，默认 20',
      },
    },
    required: ['jobName'],
  },
};

export async function handle(client, args) {
  // 统一验证逻辑，与内置工具保持一致
  const requireNonEmptyString = (value, fieldName) => {
    if (!value || typeof value !== 'string') {
      throw new Error(`${fieldName} 必须是非空字符串`);
    }
    return value;
  };

  const requirePositiveInteger = (value, fieldName) => {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
      throw new Error(`${fieldName} 必须是正数字`);
    }
    return Math.floor(value);
  };

  const validateOptionalPositiveInteger = (value, fieldName, defaultValue) => {
    if (value === undefined) return defaultValue;
    return requirePositiveInteger(value, fieldName);
  };

  const jobName = requireNonEmptyString(args?.jobName, 'jobName');
  const windowSize = validateOptionalPositiveInteger(args?.windowSize, 'windowSize', 20);

  const summary = await client.getJobHealthSummary(jobName, windowSize);
  const builds = await client.getRecentBuilds(jobName, 1);
  const last = builds[0];

  // 统一返回格式
  const createJsonResponse = (data) => {
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(data, null, 2),
        },
      ],
    };
  };

  return createJsonResponse({
    jobName: summary.jobName,
    lastBuild: last
      ? {
        number: last.number,
        url: last.url,
        result: last.result,
        building: last.building,
        timestamp: last.timestamp,
        duration: last.duration,
        triggeredBy: last.triggeredBy,
      }
      : null,
    health: {
      windowSize: summary.windowSize,
      total: summary.total,
      successCount: summary.successCount,
      failureCount: summary.failureCount,
      unstableCount: summary.unstableCount,
      abortedCount: summary.abortedCount,
      runningCount: summary.runningCount,
      successRate: summary.successRate,
      averageDurationMs: summary.averageDurationMs,
      maxDurationMs: summary.maxDurationMs,
      minDurationMs: summary.minDurationMs,
      lastResult: summary.lastResult,
      lastTimestamp: summary.lastTimestamp,
    },
  });
}

