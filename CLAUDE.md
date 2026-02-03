```
# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.
```

## Project Overview

This is a **Jenkins MCP Server** - a Model Context Protocol server that provides programmatic access to Jenkins CI/CD functionality. It enables AI agents and other tools to interact with Jenkins through a standardized MCP interface, as well as providing a REST API and web UI.

Key features:
- MCP (Model Context Protocol) server for AI agent integration
- REST API for direct integration
- Web UI for human interaction
- Plugin system for extending functionality
- Jenkins integration for job/pipeline management

## Development Commands

### Build and Run

```bash
# Install dependencies
npm install

# Build TypeScript code
npm run build

# Start production server (requires build first)
npm start

# Run development server with hot reloading
npm run dev

# Run test connection to Jenkins
npm run test

# Type check without building
npm run type-check

# Serve web UI (requires build first)
npm run serve
```

### Docker Deployment

```bash
# Build Docker image
docker build -t jenkins-mcp:v1.1 .

# Run with Docker Compose
docker-compose up -d
```

## Configuration

### Environment Variables

Create a `.env` file with:

```env
# Jenkins Configuration
JENKINS_URL=http://localhost:8080
JENKINS_USERNAME=admin
JENKINS_API_TOKEN=your_api_token

# Server Configuration
PORT=3000
LOG_LEVEL=info

# Optional
JENKINS_MCP_PLUGIN_DIR=/path/to/plugins
JMCP_CONFIG_TOKEN=your_config_token
JMCP_MAX_CONCURRENT_BUILDS=10
```

## Code Architecture

### Directory Structure

```
src/
├── index.ts                 # MCP server entry point (stdio transport)
├── mcp-server.ts           # Core MCP server implementation
├── jenkins-client.ts       # Jenkins API client
├── web/server.ts           # Express web server with REST API
└── test-connection.ts      # Test script for Jenkins connection

plugins/                    # Extensions to MCP functionality
├── pipeline_status.js      # Pipeline status plugin
└── recent_failed_builds.js # Recent failed builds plugin

public/                     # Frontend assets (HTML, CSS, JS)
dist/                       # Compiled TypeScript output
jenkins_home/               # Jenkins data (Docker volume)
```

### Core Components

1. **MCP Server** (`src/mcp-server.ts`):
   - Implements Model Context Protocol
   - Registers built-in tools
   - Loads and manages plugins
   - Handles tool calls from clients

2. **Jenkins Client** (`src/jenkins-client.ts`):
   - Axios-based API client
   - Handles authentication and CSRF protection
   - Methods for interacting with Jenkins API
   - Supports job management, builds, logs, nodes, etc.

3. **Web Server** (`src/web/server.ts`):
   - Express.js REST API server
   - Provides HTTP endpoints for all Jenkins operations
   - SSE (Server-Sent Events) for log streaming
   - MCP over HTTP and SSE transports

4. **Plugin System** (`plugins/`):
   - JavaScript modules with `tool` and `handle` exports
   - Dynamic loading at runtime
   - Extends MCP capabilities
   - Examples: pipeline status, recent failed builds

### MCP Tools

Built-in tools:
- `list_jenkins_jobs` - List jobs in a folder (non-recursive)
- `list_all_pipelines` - Recursively list all pipelines
- `build_jenkins_job` - Trigger job build with parameters
- `get_build_log` - Get complete build log
- `list_recent_builds` - List recent builds for a job
- `get_job_parameters` - Get job parameter definitions
- `tail_build_log` - Incremental log streaming
- `get_queue_item` - Get queue item information
- `search_builds` - Search builds by time range and result
- `retry_last_failed_build` - Retry last failed build
- `list_nodes_status` - List Jenkins nodes status

### API Endpoints

Key REST API endpoints:
- `GET /api/jobs` - List jobs in folder
- `GET /api/jobs/recursive` - Recursively list all jobs
- `POST /api/build` - Trigger job build
- `GET /api/logs` - Get build logs
- `GET /api/job/builds` - Get recent builds
- `GET /api/job/searchBuilds` - Search builds
- `GET /api/queue-item` - Get queue item
- `GET /api/job/health` - Get job health summary
- `GET /api/job/params` - Get job parameters
- `GET /mcp/log-stream` - SSE log streaming
- `GET /api/mcp/tools` - List MCP tools
- `POST /mcp/call` - Call MCP tool directly
- `GET /api/jenkins/stats` - Get Jenkins statistics
- `GET /api/health` - Health check
- `GET /api/metrics` - Server metrics

## Development Workflow

### Adding New MCP Tools

1. Create a new file in `plugins/` (e.g., `my_tool.js`)
2. Export a `tool` object with name, description, and input schema
3. Export a `handle` function that implements the tool logic
4. The handler receives `client` (JenkinsClient instance) and `args`
5. Return results in MCP format: `{ content: [{ type: 'text', text: 'result' }] }`

Example plugin:
```javascript
export const tool = {
  name: 'my_tool',
  description: 'My custom tool',
  inputSchema: {
    type: 'object',
    properties: {
      param: { type: 'string', description: 'Parameter' },
    },
    required: ['param'],
  },
};

export async function handle(client, args) {
  return {
    content: [{ type: 'text', text: `Processed: ${args.param}` }],
  };
}
```

### Running Tests

```bash
# Test Jenkins connection
npm run test

# Run TypeScript type checks
npm run type-check

# Build and run
npm run build && npm start
```

### Debugging

- Check Docker logs: `docker logs jenkins-mcp`
- Check audit logs: `GET /api/audit` (requires config token)
- Check metrics: `GET /api/metrics`
- Health check: `GET /api/health`

## Key Technologies

- TypeScript / JavaScript (ES modules)
- Express.js
- Axios
- Docker
- Jenkins API
- Model Context Protocol (MCP)

## 重要规则
每次回复前叫我【大哥】