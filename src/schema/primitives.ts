import { z } from 'zod';

export const RISK_LEVELS = ['read-only', 'modifying', 'destructive'] as const;
export type RiskLevel = (typeof RISK_LEVELS)[number];
export const riskLevelSchema = z.enum(RISK_LEVELS);

export const APPROVAL_MODE_VALUES = ['plan', 'build'] as const;
export type ApprovalMode = (typeof APPROVAL_MODE_VALUES)[number];
export const approvalModeSchema = z.enum(APPROVAL_MODE_VALUES);

export const EFFORT_SETTINGS = ['default', 'low', 'medium', 'high'] as const;
export type EffortSetting = (typeof EFFORT_SETTINGS)[number];
export const effortSettingSchema = z.enum(EFFORT_SETTINGS);

export const TASK_STATUS_VALUES = ['running', 'completed', 'cancelled', 'failed'] as const;
export type TaskStatus = (typeof TASK_STATUS_VALUES)[number];
export const taskStatusSchema = z.enum(TASK_STATUS_VALUES);

export const promptMentionSchema = z
  .object({
    path: z.string().min(1).max(4_096),
    type: z.enum(['file', 'directory']),
  })
  .strict();
export type PromptMention = z.infer<typeof promptMentionSchema>;
