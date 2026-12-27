import type { HostView } from '../core/types.js';
import type { UIState } from './state.js';
import { initialUIState } from './state.js';

export type StorySurface = 'header' | 'report' | 'btw' | 'upgrade' | 'tabs' | 'toast';

export interface TuiStory {
  id: string;
  title: string;
  description: string;
  /** Production component surface rendered by the native story harness. */
  surface?: StorySurface;
  /** State patch merged over `initialUIState()`. */
  state: Partial<UIState>;
  viewport?: { width: number; height: number };
}

function hostView(
  name: string,
  patch: {
    tags?: string[];
    group?: string;
    status?: HostView['status'];
    lastConnectedAt?: number;
    error?: string;
  } = {},
): HostView {
  return {
    host: {
      name,
      address: `10.0.0.${name.length}`,
      port: 22,
      user: 'deploy',
      auth: { type: 'agent' },
      tags: patch.tags ?? [],
      ...(patch.group ? { group: patch.group } : {}),
    },
    status: patch.status ?? 'disconnected',
    attempt: 0,
    ...(patch.lastConnectedAt !== undefined ? { lastConnectedAt: patch.lastConnectedAt } : {}),
    ...(patch.error ? { error: patch.error } : {}),
  };
}

const HOSTS: HostView[] = [
  hostView('web-01', { tags: ['web', 'prod'], group: 'eu-west', status: 'connected', lastConnectedAt: 1 }),
  hostView('web-02', { tags: ['web', 'prod'], group: 'eu-west', status: 'disconnected' }),
  hostView('db-01', {
    tags: ['db', 'prod'],
    group: 'eu-west',
    status: 'error',
    error: 'connection refused',
  }),
];

/** Canonical fixture states shared by pure view-model tests and native stories. */
export const TUI_STORIES: readonly TuiStory[] = [
  {
    id: 'welcome',
    title: 'Welcome',
    description: 'Fresh session with a selected model and targets.',
    state: {
      hosts: HOSTS,
      targetExpression: 'all',
      targetHosts: ['web-01', 'web-02', 'db-01'],
      targetLabel: '[target: 3/3 hosts]',
      modelId: 'mock',
      modelLabel: 'Mock · mock/mock-model',
      showWelcome: true,
      workspaceRoot: '/srv/app',
    },
  },
  {
    id: 'transcript',
    title: 'Transcript',
    description: 'Expanded tool execution with per-host output and a final answer.',
    state: {
      hosts: HOSTS,
      targetExpression: 'web-01',
      targetHosts: ['web-01'],
      targetLabel: '[target: web-01]',
      modelId: 'mock',
      modelLabel: 'Mock · mock/mock-model',
      showWelcome: false,
      activeTurnId: 'turn-1',
      turns: {
        'turn-1': { id: 'turn-1', expanded: true, startedAt: 10, finishedAt: 40 },
      },
      transcript: [
        {
          id: 't1',
          kind: 'user',
          text: 'Check disk space on web-01',
          at: 10,
          turnId: 'turn-1',
          mode: 'build',
          mentions: [{ path: 'ops/deploy.sh', type: 'file' }],
        },
        {
          id: 't2',
          kind: 'thinking',
          text: 'Inspecting filesystem usage.',
          at: 12,
          turnId: 'turn-1',
        },
        {
          id: 't3',
          kind: 'tool',
          text: 'read-only: df -h',
          detail: 'df -h',
          risk: 'read-only',
          tool: 'run_command',
          hosts: ['web-01'],
          state: 'ok',
          at: 14,
          turnId: 'turn-1',
        },
        {
          id: 't4',
          kind: 'host-output',
          host: 'web-01',
          command: 'df -h',
          stdout: 'Filesystem Size Used Avail Use% Mounted on\n/dev/sda1 100G 58G 42G 58% /',
          stderr: '',
          status: 'ok',
          exitCode: 0,
          durationMs: 120,
          collapsed: false,
          toolId: 't3',
          at: 15,
          turnId: 'turn-1',
        },
        {
          id: 't5',
          kind: 'assistant',
          text: 'web-01 has **42G** free on `/`.',
          at: 20,
          turnId: 'turn-1',
        },
        { id: 't6', kind: 'summary', text: 'Task completed', status: 'completed', at: 21, turnId: 'turn-1' },
      ],
    },
  },
  {
    id: 'approval',
    title: 'Approval dialog',
    description: 'Destructive command approval with risk and capability details.',
    state: {
      hosts: HOSTS,
      targetExpression: 'web-01',
      targetHosts: ['web-01'],
      targetLabel: '[target: web-01]',
      sessionId: 'ses_story000001',
      modelId: 'mock',
      modelLabel: 'Mock · mock/mock-model',
      showWelcome: false,
      interaction: {
        type: 'approval',
        mode: 'decide',
        draft: '',
        detailScroll: 0,
        answerIndex: 0,
        answerCustom: false,
        answer: '',
        sessionId: 'ses_story000001',
        sessionTitle: 'Disk check',
        request: {
          id: 'approval-1',
          kind: 'command',
          title: 'Approve DESTRUCTIVE command?',
          detail:
            'Risk: destructive\nCapabilities: exec\nPolicy: exec.destroy.ask\nHosts (1): web-01\n\n$ systemctl restart nginx',
          hosts: ['web-01'],
          risk: 'destructive',
          command: 'systemctl restart nginx',
          capabilities: ['exec'],
        },
      },
    },
  },
  {
    id: 'approval-plan-commands',
    title: 'Plan approval with commands',
    description: 'Plan that lists the exact commands its approval lets run.',
    state: {
      hosts: HOSTS,
      targetExpression: 'web-01',
      targetHosts: ['web-01'],
      targetLabel: '[target: web-01]',
      sessionId: 'ses_story000001',
      modelId: 'mock',
      modelLabel: 'Mock · mock/mock-model',
      showWelcome: false,
      interaction: {
        type: 'approval',
        mode: 'decide',
        draft: '1. Install htop.\n2. Clear the old cache.',
        detailScroll: 0,
        answerIndex: 0,
        answerCustom: false,
        answer: '',
        sessionId: 'ses_story000001',
        sessionTitle: 'Install htop',
        request: {
          id: 'approval-3',
          kind: 'plan',
          title: 'Approve plan?',
          detail:
            'Approving runs these once on each host without asking again:\n  1. $ apt-get install -y htop\n     on web-01, with sudo\n\nThese still ask when they run:\n  2. $ rm -rf /var/cache/app\n     on web-01 — destructive: Recursive delete\n\nIf you edit the plan, every change asks again.\n\nPlan:\n1. Install htop.\n2. Clear the old cache.',
          hosts: [],
          command: '1. Install htop.\n2. Clear the old cache.',
          taskGrant: ['sudo: apt-get install -y htop (web-01)'],
        },
      },
    },
  },
  {
    id: 'approval-rolling-runbook',
    title: 'Rolling runbook preview',
    description: 'One approval covers the ordinary steps of every batch; there is no separate task grant.',
    state: {
      hosts: HOSTS,
      targetExpression: 'web-01',
      targetHosts: ['web-01'],
      targetLabel: '[target: web-01]',
      sessionId: 'ses_story000001',
      modelId: 'mock',
      modelLabel: 'Mock · mock/mock-model',
      showWelcome: false,
      interaction: {
        type: 'approval',
        mode: 'decide',
        draft: '',
        detailScroll: 0,
        answerIndex: 0,
        answerCustom: false,
        answer: '',
        sessionId: 'ses_story000001',
        sessionTitle: 'Deploy app',
        request: {
          id: 'approval-4',
          kind: 'runbook',
          title: 'Run runbook?',
          detail:
            'Approving runs these once on each host without asking again:\n  Step 1\n\nRunbook: Deploy app (deploy)\nTarget: tag:web -> web-01, web-02\nRollout: 2 batches, stops at the first failed host\n  Batch 1: web-01\n  Batch 2: web-02\n\n1. Restart  modifying  [web-01, web-02]\n   $ systemctl restart nginx',
          hosts: ['web-01', 'web-02'],
          command: 'Runbook: Deploy app (deploy)',
          taskGrant: ['systemctl restart nginx (web-01, web-02)'],
        },
      },
    },
  },
  {
    id: 'approval-task-grant',
    title: 'Approval dialog with a task grant',
    description: 'Routine change that can be allowed for the rest of the task.',
    state: {
      hosts: HOSTS,
      targetExpression: 'web-01',
      targetHosts: ['web-01'],
      targetLabel: '[target: web-01]',
      sessionId: 'ses_story000001',
      modelId: 'mock',
      modelLabel: 'Mock · mock/mock-model',
      showWelcome: false,
      interaction: {
        type: 'approval',
        mode: 'decide',
        draft: '',
        detailScroll: 0,
        answerIndex: 0,
        answerCustom: false,
        answer: '',
        sessionId: 'ses_story000001',
        sessionTitle: 'Reload nginx',
        request: {
          id: 'approval-2',
          kind: 'command',
          title: 'Approve modifying command?',
          detail:
            'Risk: modifying\nCapabilities: exec\nPolicy: exec.mutate.ask\nHosts (1): web-01\n\n$ systemctl reload nginx\n\nAllowing for this task stops asking, on these hosts, to:\n  • restart or reload service nginx',
          hosts: ['web-01'],
          risk: 'modifying',
          command: 'systemctl reload nginx',
          capabilities: ['exec'],
          taskGrant: ['restart or reload service nginx'],
        },
      },
    },
  },
  {
    id: 'menu-sessions',
    title: 'Session picker',
    description: 'Saved sessions menu with a destructive delete target armed.',
    state: {
      hosts: HOSTS,
      sessionId: 'ses_story000001',
      sessionTabs: [
        { id: 'ses_story000001', title: 'Disk check' },
        { id: 'ses_story000002', title: 'Restart nginx' },
      ],
      menu: {
        kind: 'sessions',
        title: 'Sessions',
        items: [
          { id: 'session:ses_story000001', label: 'Disk check', description: '2 turns · just now' },
          { id: 'session:ses_story000002', label: 'Restart nginx', description: '1 turn · yesterday' },
        ],
        index: 1,
        multiple: false,
        selected: [],
      },
    },
  },
  {
    id: 'report',
    title: 'Report dialog',
    description: 'Scrollable /context report in the shared text dialog.',
    surface: 'report',
    state: {
      report: {
        title: '/context',
        subtitle: 'Session context',
        body: 'Summary\n\nEarlier context noted.\n\nRetained turns: 2',
        scroll: 0,
      },
    },
  },
  {
    id: 'btw',
    title: '/btw dialog',
    description: 'Side answer rendered in the shared floating text panel.',
    surface: 'btw',
    state: {
      btw: {
        question: 'Why is disk usage high?',
        answer: 'Log rotation is disabled and `/var/log/app.log` is 12G.',
        status: 'done',
        scroll: 0,
      },
    },
  },
  {
    id: 'upgrade',
    title: 'Upgrade dialog',
    description: 'Available release prompt with install and cancel actions.',
    surface: 'upgrade',
    state: {
      upgradeDialog: { phase: 'available', current: '0.2.4', latest: '0.2.7' },
    },
  },
  {
    id: 'upgrade-daemon',
    title: 'Upgrade dialog with an old daemon',
    description: 'Installed release while the background daemon still runs the old one.',
    surface: 'upgrade',
    state: {
      upgradeDialog: { phase: 'installed', current: '0.2.4', latest: '0.2.7', daemonVersion: '0.2.4' },
    },
  },
  {
    id: 'header-daemon-lost',
    title: 'Header after losing the daemon',
    description: 'Task server status on the right of the header.',
    surface: 'header',
    state: { serverStatus: 'lost' },
  },
  {
    id: 'session-tabs',
    title: 'Session tabs',
    description: 'Tab strip with a running session and an attention blink.',
    surface: 'tabs',
    state: {
      sessionId: 'ses_story000001',
      sessionTabs: [
        { id: 'ses_story000001', title: 'Disk check' },
        { id: 'ses_story000002', title: 'Restart nginx', running: true },
        { id: 'ses_story000003', title: 'Rotate logs', running: true, attention: true },
      ],
    },
  },
  {
    id: 'toast',
    title: 'Toast',
    description: 'Transient success notification.',
    surface: 'toast',
    state: {
      toast: { id: 1, text: 'Copied to clipboard', tone: 'success', at: 1 },
    },
  },
];

export function storyState(story: TuiStory): UIState {
  return {
    ...initialUIState(),
    ready: true,
    workspaceRoot: '/srv/app',
    ...story.state,
  };
}
