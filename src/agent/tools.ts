import type { LLMToolUseBlock } from '../llm/types.js';
import type { TaskRecord } from '../core/types.js';
import type { ToolResult } from '../tools/executor.js';
import type { AgentRuntime } from './runtime.js';
import type { RunTaskOptions } from './types.js';

export function executeTool(
  runtime: AgentRuntime,
  toolUse: LLMToolUseBlock,
  task: TaskRecord,
  targetSet: Set<string>,
  run: RunTaskOptions,
  signal: AbortSignal,
): Promise<ToolResult> | ToolResult {
  const context = {
    taskId: task.id,
    callId: toolUse.id,
    prompt: run.prompt,
    targetExpression: run.targetExpression,
    targetHosts: run.targetHosts,
    targetSet,
    signal,
    ...(task.plan ? { plan: task.plan } : {}),
    ...(task.planHash ? { planHash: task.planHash } : {}),
    ...(run.workspace ? { workspace: run.workspace } : {}),
  };
  const executor = runtime.options.executor;
  switch (toolUse.name) {
    case 'run_command':
      return executor.runCommand(toolUse.input, context);
    case 'read_file':
      return executor.readFile(toolUse.input, context);
    case 'write_file':
      if (runtime.readOnly) {
        return {
          tool: 'write_file',
          ok: false,
          summary: 'BLOCKED: this session is in plan mode. Switch to build mode to write files.',
          results: [],
        };
      }
      return executor.writeFile(toolUse.input, context);
    case 'edit_file':
      if (runtime.readOnly) {
        return {
          tool: 'edit_file',
          ok: false,
          summary: 'BLOCKED: this session is in plan mode. Switch to build mode to edit files.',
          results: [],
        };
      }
      return executor.editFile(toolUse.input, context);
    case 'list_files':
      return executor.listFiles(toolUse.input, context);
    case 'glob':
      return executor.glob(toolUse.input, context);
    case 'grep':
      return executor.grep(toolUse.input, context);
    case 'delete_file':
      if (runtime.readOnly) {
        return {
          tool: 'delete_file',
          ok: false,
          summary: 'BLOCKED: this session is in plan mode. Switch to build mode to delete files.',
          results: [],
        };
      }
      return executor.deleteFile(toolUse.input, context);
    case 'move_file':
      if (runtime.readOnly) {
        return {
          tool: 'move_file',
          ok: false,
          summary: 'BLOCKED: this session is in plan mode. Switch to build mode to move files.',
          results: [],
        };
      }
      return executor.moveFile(toolUse.input, context);
    case 'mkdir':
      if (runtime.readOnly) {
        return {
          tool: 'mkdir',
          ok: false,
          summary: 'BLOCKED: this session is in plan mode. Switch to build mode to create directories.',
          results: [],
        };
      }
      return executor.mkdir(toolUse.input, context);
    case 'upload_file':
      if (runtime.readOnly) {
        return {
          tool: 'upload_file',
          ok: false,
          summary: 'BLOCKED: this session is in plan mode. Switch to build mode to upload files.',
          results: [],
        };
      }
      return executor.uploadFile(toolUse.input, context);
    case 'download_file':
      if (runtime.readOnly) {
        return {
          tool: 'download_file',
          ok: false,
          summary: 'BLOCKED: this session is in plan mode. Switch to build mode to download files.',
          results: [],
        };
      }
      return executor.downloadFile(toolUse.input, context);
    case 'ask_user':
      return executor.askUser(toolUse.input, context);
    case 'propose_plan':
      return executor.proposePlan(toolUse.input, context);
    case 'summarize':
      return executor.summarize(toolUse.input, context);
    default:
      return {
        tool: toolUse.name,
        ok: false,
        summary: `Unknown tool "${toolUse.name}".`,
        results: [],
      };
  }
}
