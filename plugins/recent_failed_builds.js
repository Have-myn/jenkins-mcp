export const tool = {
  name: 'recent_failed_builds',
  description: '查看指定 Jenkins 作业最近失败的构建列表',
  inputSchema: {
    type: 'object',
    properties: {
      jobName: {
        type: 'string',
        description: 'Jenkins 作业全名，例如 "folder/my-job"',
      },
      limit: {
        type: 'number',
        description: '最多返回多少条失败记录，默认 10',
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
  const limit = validateOptionalPositiveInteger(args?.limit, 'limit', 10);

  const failedBuilds = await client.searchBuilds(jobName, {
    result: 'FAILURE',
    limit,
  });

  const simplified = failedBuilds.map((b) => ({
    number: b.number,
    url: b.url,
    result: b.result,
    timestamp: b.timestamp,
    duration: b.duration,
    triggeredBy: b.triggeredBy,
  }));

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
    jobName,
    total: simplified.length,
    builds: simplified,
  });
}

