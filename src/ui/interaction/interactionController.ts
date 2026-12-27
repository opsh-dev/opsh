import { approvalIncludesGrant } from '../../core/approvals.js';
import type { ApprovalDecision, ApprovalRequest } from '../../core/types.js';
import { discoverPrivateKeys, nextKeyPath } from '../../ssh/keys.js';
import type { UiErrorDeps, UiNoticeDeps, UiStateDeps } from '../controllerDeps.js';
import {
  HOST_AUTH_OPTIONS,
  HOST_PLATFORM_OPTIONS,
  HOST_SHELL_OPTIONS,
  hostFormFields,
  projectHostError,
  type HostAuthOption,
  type HostFormValues,
} from '../hosts/hostForm.js';
import { defaultShellForHost } from '../../core/profile.js';
import type { HostPlatform, TargetShell } from '../../config/types.js';
import type { Interaction, InteractionResult, PendingInteraction } from './types.js';

export interface InteractionDeps extends UiStateDeps, UiNoticeDeps, UiErrorDeps {
  /** Mark or clear the session whose dialog is waiting; never switches tabs. */
  setSessionAttention: (id: string, attention: boolean) => void;
  /** Current display title for a session. */
  sessionTitle: (id: string) => string | undefined;
  deleteHost: (name: string) => Promise<void>;
  deleteSession: (id: string, title: string) => Promise<boolean> | void;
  createGroup: (name: string) => void;
  renameGroup: (oldName: string, name: string) => void;
  deleteGroup: (name: string) => void;
  saveHostForm: (mode: 'add' | 'edit', originalName: string | undefined, values: HostFormValues) => void;
  /** Hosts from the project `opsh.yaml`, which the form cannot change. */
  isProjectHost: (name: string) => boolean;
  getPrivateKeys: () => string[];
  setPrivateKeys: (keys: string[]) => void;
  isInitialized: () => boolean;
}

/**
 * Owns the modal interaction queue: approval and plan editing, confirmation
 * dialogs, secret prompts, and the host form. Session-bound interactions wait
 * per session; only the dialog for the active session is visible, and the
 * requesting tab blinks until it is resolved.
 */
export class InteractionController {
  /** Every unresolved interaction, including the visible one. */
  private pending: PendingInteraction[] = [];
  /** The interaction currently visible for the active session. */
  private activeInteraction?: PendingInteraction;
  /** Sessions with at least one unresolved interaction. */
  private attention = new Set<string>();

  constructor(private readonly deps: InteractionDeps) {}

  enqueue(
    publicInteraction: Interaction,
    resolve: (result: InteractionResult) => void,
    sessionId?: string,
  ): void {
    const pending: PendingInteraction = {
      public: publicInteraction,
      resolve,
      ...(sessionId ? { sessionId } : {}),
    };
    this.pending.push(pending);
    this.refresh();
  }

  /** Recompute the visible interaction after the active tab changes. */
  syncActiveSession(): void {
    this.refresh();
  }

  /** Resolve every pending interaction as cancelled. Used on shutdown. */
  cancelAll(): void {
    const pending = [...this.pending];
    this.pending = [];
    this.activeInteraction = undefined;
    this.deps.update({ interaction: undefined });
    this.syncAttention();
    for (const item of pending) item.resolve({ approved: false });
  }

  /** One interaction is visible; hidden session-bound ones stay pending. */
  private isVisible(pending: PendingInteraction): boolean {
    const sessionId = this.deps.getState().sessionId;
    return !pending.sessionId || !sessionId || pending.sessionId === sessionId;
  }

  private refresh(): void {
    if (
      this.activeInteraction &&
      (!this.pending.includes(this.activeInteraction) || !this.isVisible(this.activeInteraction))
    ) {
      this.activeInteraction = undefined;
      this.deps.update({ interaction: undefined });
    }
    if (!this.activeInteraction) {
      const next = this.pending.find((item) => this.isVisible(item));
      if (next) this.activate(next);
    }
    this.syncAttention();
  }

  private activate(pending: PendingInteraction): void {
    this.activeInteraction = pending;
    if (pending.sessionId && pending.public.type === 'approval') {
      pending.public.sessionId = pending.sessionId;
      const title = this.deps.sessionTitle(pending.sessionId);
      if (title) pending.public.sessionTitle = title;
    }
    if (pending.sessionId && pending.public.type === 'text-prompt') {
      pending.public.sessionId = pending.sessionId;
    }
    this.deps.update({
      interaction: pending.public,
    });
  }

  private syncAttention(): void {
    const next = new Set(
      this.pending.flatMap((item) => (item.sessionId ? [item.sessionId] : [])),
    );
    for (const id of this.attention) {
      if (!next.has(id)) this.deps.setSessionAttention(id, false);
    }
    for (const id of next) {
      if (!this.attention.has(id)) this.deps.setSessionAttention(id, true);
    }
    this.attention = next;
  }

  private finishInteraction(result: InteractionResult): void {
    const active = this.activeInteraction;
    if (!active) return;
    this.activeInteraction = undefined;
    this.pending = this.pending.filter((item) => item !== active);
    this.deps.update({ interaction: undefined });
    active.resolve(result);
    this.refresh();
  }

  async requestApproval(
    request: ApprovalRequest,
    signal?: AbortSignal,
    sessionId?: string,
  ): Promise<ApprovalDecision> {
    if (signal?.aborted) return { approved: false, source: 'user' };
    return new Promise<ApprovalDecision>((resolve) => {
      // The detail also lists the checked commands, which are not part of the plan's text.
      const draft =
        request.kind === 'plan' || request.kind === 'runbook-save'
          ? (request.command ?? request.detail)
          : '';
      const publicInteraction: Interaction = {
        type: 'approval',
        request,
        mode: request.kind === 'question' ? 'answer' : 'decide',
        draft,
        detailScroll: 0,
        answerIndex: 0,
        answerCustom: request.kind === 'question' && (request.options?.length ?? 0) === 0,
        answer: '',
      };
      const onAbort = (): void => {
        signal?.removeEventListener('abort', onAbort);
        if (this.activeInteraction?.public === publicInteraction) {
          this.finishInteraction({ approved: false });
        } else {
          const index = this.pending.findIndex((item) => item.public === publicInteraction);
          if (index >= 0) {
            const [pending] = this.pending.splice(index, 1);
            pending?.resolve({ approved: false });
            this.syncAttention();
          }
        }
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.enqueue(
        publicInteraction,
        (result) => {
          signal?.removeEventListener('abort', onAbort);
          resolve({
            approved: result.approved ?? false,
            source: 'user',
            ...(result.forTask ? { forTask: true } : {}),
            ...(result.editedText !== undefined ? { editedText: result.editedText } : {}),
            ...(result.answer !== undefined ? { answer: result.answer } : {}),
          });
        },
        sessionId,
      );
    });
  }

  /** Approve and stop asking for the same changes until the task ends. */
  approveForTask(): void {
    const interaction = this.deps.getState().interaction;
    if (interaction?.type !== 'approval' || interaction.mode !== 'decide' || !interaction.request.taskGrant) return;
    this.finishInteraction({ approved: true, forTask: true });
  }

  respondApproval(approved: boolean): void {
    const interaction = this.deps.getState().interaction;
    if (!interaction || interaction.type !== 'approval') {
      this.deps.notice('No pending approval.', 'warn');
      return;
    }
    // Approving an unedited plan or a rolling runbook approves the commands its dialog lists.
    const listed = approvalIncludesGrant(interaction.request) && interaction.mode === 'decide';
    this.finishInteraction({
      approved,
      ...(approved && listed && interaction.request.taskGrant ? { forTask: true } : {}),
      ...(interaction.mode === 'edit-plan' ? { editedText: interaction.draft } : {}),
      ...(interaction.mode === 'answer' ? { answer: interaction.answer } : {}),
    });
  }

  submitApprovalAnswer(): void {
    const interaction = this.deps.getState().interaction;
    if (!interaction || interaction.type !== 'approval') return;
    if (interaction.mode === 'edit-plan') {
      this.finishInteraction({ approved: true, editedText: interaction.draft });
    } else if (interaction.mode === 'answer') {
      if (interaction.answerCustom && !interaction.answer.trim()) return;
      this.finishInteraction({ approved: true, answer: interaction.answer });
    }
  }

  setAnswerIndex(index: number): void {
    const interaction = this.deps.getState().interaction;
    if (!interaction || interaction.type !== 'approval' || interaction.mode !== 'answer') return;
    const total = (interaction.request.options?.length ?? 0) + 1;
    const answerIndex = Math.max(0, Math.min(total - 1, Math.trunc(index)));
    this.deps.update({ interaction: { ...interaction, answerIndex } });
  }

  answerMove(delta: number): void {
    const interaction = this.deps.getState().interaction;
    if (!interaction || interaction.type !== 'approval' || interaction.mode !== 'answer') return;
    const total = (interaction.request.options?.length ?? 0) + 1;
    if (total <= 1) return;
    const answerIndex = (interaction.answerIndex + delta + total) % total;
    this.deps.update({ interaction: { ...interaction, answerIndex } });
  }

  chooseAnswer(): void {
    const interaction = this.deps.getState().interaction;
    if (!interaction || interaction.type !== 'approval' || interaction.mode !== 'answer') return;
    const options = interaction.request.options ?? [];
    if (options.length === 0) return;
    const answer = options[interaction.answerIndex];
    if (answer !== undefined) {
      this.finishInteraction({ approved: true, answer });
      return;
    }
    this.deps.update({ interaction: { ...interaction, answerCustom: true, answer: '' } });
  }

  backToAnswerChoices(): void {
    const interaction = this.deps.getState().interaction;
    if (!interaction || interaction.type !== 'approval' || interaction.mode !== 'answer') return;
    if ((interaction.request.options?.length ?? 0) === 0) {
      this.finishInteraction({ approved: false });
      return;
    }
    this.deps.update({ interaction: { ...interaction, answerCustom: false, answer: '' } });
  }

  setApprovalDraft(text: string): void {
    const interaction = this.deps.getState().interaction;
    if (!interaction || interaction.type !== 'approval') return;
    if (interaction.draft === text) return;
    this.deps.update({ interaction: { ...interaction, draft: text.replace(/\r\n/g, '\n') } });
  }

  scrollApprovalDetail(delta: number, maxScroll: number): void {
    const interaction = this.deps.getState().interaction;
    if (!interaction || interaction.type !== 'approval') return;
    const detailScroll = Math.max(
      0,
      Math.min(Math.max(0, maxScroll), interaction.detailScroll + delta),
    );
    this.deps.update({ interaction: { ...interaction, detailScroll } });
  }

  setApprovalDetailScroll(offset: number): void {
    const interaction = this.deps.getState().interaction;
    if (!interaction || interaction.type !== 'approval') return;
    const detailScroll = Math.max(0, Math.trunc(offset));
    if (detailScroll !== interaction.detailScroll) {
      this.deps.update({ interaction: { ...interaction, detailScroll } });
    }
  }

  setApprovalAnswer(answer: string): void {
    const interaction = this.deps.getState().interaction;
    if (!interaction || interaction.type !== 'approval') return;
    this.deps.update({ interaction: { ...interaction, answer } });
  }

  setApprovalMode(mode: 'decide' | 'edit-plan' | 'answer'): void {
    const interaction = this.deps.getState().interaction;
    if (!interaction || interaction.type !== 'approval') return;
    this.deps.update({ interaction: { ...interaction, mode } });
  }

  respondConfirm(approved: boolean): void {
    const interaction = this.deps.getState().interaction;
    if (!interaction || interaction.type !== 'confirm') return;
    if (approved && interaction.action === 'delete-host') {
      void this.deps.deleteHost(interaction.host);
    }
    if (approved && interaction.action === 'delete-group') {
      this.deps.deleteGroup(interaction.group);
    }
    if (approved && interaction.action === 'delete-session') {
      void this.deps.deleteSession(interaction.sessionId, interaction.sessionTitle);
    }
    this.finishInteraction({ approved });
  }

  cancelInteraction(): void {
    const interaction = this.deps.getState().interaction;
    if (!interaction) return;
    if (interaction.type === 'secret') {
      this.finishInteraction({ secret: '' });
    } else if (interaction.type === 'host-form') {
      this.finishInteraction({});
    } else {
      this.finishInteraction({ approved: false });
    }
  }

  async requestText(
    title: string,
    label: string,
    signal?: AbortSignal,
    sessionId?: string,
    initialValue = '',
  ): Promise<string> {
    if (signal?.aborted) throw new Error('opsh: prompt cancelled');
    return new Promise<string>((resolve, reject) => {
      const publicInteraction: Interaction = {
        type: 'text-prompt',
        title,
        label,
        value: initialValue,
      };
      const onAbort = (): void => {
        signal?.removeEventListener('abort', onAbort);
        if (this.activeInteraction?.public === publicInteraction) {
          this.finishInteraction({});
        } else {
          const index = this.pending.findIndex((item) => item.public === publicInteraction);
          if (index >= 0) this.pending.splice(index, 1);
          this.syncAttention();
        }
        reject(new Error('opsh: prompt cancelled'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.enqueue(
        publicInteraction,
        (result) => {
          signal?.removeEventListener('abort', onAbort);
          const text = result.text?.trim();
          if (!text) {
            reject(new Error('opsh: prompt cancelled'));
            return;
          }
          resolve(text);
        },
        sessionId,
      );
    });
  }

  setTextPromptValue(value: string): void {
    const interaction = this.deps.getState().interaction;
    if (!interaction || interaction.type !== 'text-prompt') return;
    this.deps.update({ interaction: { ...interaction, value } });
  }

  submitTextPrompt(): void {
    const interaction = this.deps.getState().interaction;
    if (!interaction || interaction.type !== 'text-prompt') return;
    if (!interaction.value.trim()) return;
    this.finishInteraction({ text: interaction.value });
  }

  async requestSecret(
    title: string,
    label: string,
    host: string,
    signal?: AbortSignal,
    footer?: string,
  ): Promise<string> {
    if (signal?.aborted) throw new Error('opsh: prompt cancelled');
    return new Promise<string>((resolve, reject) => {
      const publicInteraction: Interaction = {
        type: 'secret',
        title,
        label,
        host,
        value: '',
        ...(footer ? { footer } : {}),
      };
      const onAbort = (): void => {
        signal?.removeEventListener('abort', onAbort);
        if (this.activeInteraction?.public === publicInteraction) {
          this.finishInteraction({ secret: '' });
        } else {
          const index = this.pending.findIndex((item) => item.public === publicInteraction);
          if (index >= 0) {
            this.pending.splice(index, 1);
            this.syncAttention();
          }
        }
        reject(new Error('opsh: prompt cancelled'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.enqueue(publicInteraction, (result) => {
        signal?.removeEventListener('abort', onAbort);
        if (!result.secret) {
          reject(new Error('opsh: prompt cancelled'));
          return;
        }
        resolve(result.secret);
      });
    });
  }

  setSecretValue(value: string): void {
    const interaction = this.deps.getState().interaction;
    if (!interaction || interaction.type !== 'secret') return;
    this.deps.update({ interaction: { ...interaction, value } });
  }

  submitSecret(): void {
    const interaction = this.deps.getState().interaction;
    if (!interaction || interaction.type !== 'secret') return;
    this.finishInteraction({ secret: interaction.value });
  }

  openHostForm(
    mode: 'add' | 'edit',
    defaults?: { group?: string; host?: string },
    hosts = false,
  ): void {
    const state = this.deps.getState();
    const existing =
      mode === 'edit'
        ? defaults?.host
          ? state.hosts.find((view) => view.host.name === defaults.host)?.host
          : state.hosts[state.sidebarIndex]?.host
        : undefined;
    if (mode === 'edit' && defaults?.host && !existing) {
      this.deps.error(`Host ${defaults.host} no longer exists.`);
      return;
    }
    if (existing && this.deps.isProjectHost(existing.name)) {
      this.deps.error(projectHostError(existing.name));
      return;
    }
    const auth = existing?.auth;
    const platform = existing ? (existing.platform ?? 'linux') : 'auto';
    const values: HostFormValues = {
      name: existing?.name ?? '',
      address: existing?.address ?? '',
      port: String(existing?.port ?? 22),
      user: existing?.user ?? process.env.USER ?? '',
      auth: auth?.type ?? 'agent',
      keyPath: auth?.type === 'key' ? auth.keyPath : '',
      platform,
      shell: existing?.shell ?? defaultShellForHost(platform as HostPlatform) ?? '',
      allowCommands: existing?.commandAllowlist?.join(',') ?? '',
      tags: existing?.tags.join(',') ?? '',
      group: existing?.group ?? defaults?.group ?? '',
      proxyJump: existing?.proxyJump ?? '',
      proxyCommand: existing?.proxyCommand ?? '',
      hostKeyAlias: existing?.hostKeyAlias ?? '',
    };
    this.enqueueInteraction({
      type: 'host-form',
      mode,
      ...(existing ? { originalName: existing.name } : {}),
      values,
      fieldIndex: 0,
      keyOptions: [...this.deps.getPrivateKeys()],
      ...(hosts ? { hosts: true } : {}),
    });
    // Re-scan when a form opens, but only after init (unit tests skip the FS).
    if (this.deps.isInitialized()) void this.refreshPrivateKeys();
  }

  private async refreshPrivateKeys(): Promise<void> {
    const keys = await discoverPrivateKeys().catch(() => []);
    this.deps.setPrivateKeys(keys);
    const interaction = this.deps.getState().interaction;
    if (!interaction || interaction.type !== 'host-form') return;
    const values = { ...interaction.values };
    // If the form was opened before discovery finished, fill the first key.
    if (values.auth === 'key' && !values.keyPath.trim() && keys.length > 0) {
      values.keyPath = keys[0]!;
    }
    this.deps.update({ interaction: { ...interaction, values, keyOptions: keys } });
  }

  enqueueInteraction(interaction: Interaction, sessionId?: string): void {
    this.enqueue(
      interaction,
      (result) => {
        if (interaction.type === 'host-form' && result.form) {
          this.deps.saveHostForm(interaction.mode, interaction.originalName, result.form);
        }
        if (interaction.type === 'group-form' && result.text?.trim()) {
          if (interaction.mode === 'create') this.deps.createGroup(result.text);
          else if (interaction.originalName) this.deps.renameGroup(interaction.originalName, result.text);
        }
      },
      sessionId,
    );
  }

  openGroupPrompt(mode: 'create' | 'rename', originalName?: string, hosts = false): void {
    this.enqueueInteraction({
      type: 'group-form',
      mode,
      title: mode === 'create' ? 'New group' : `Rename group ${originalName ?? ''}`.trim(),
      label: mode === 'create' ? 'Name' : 'New name',
      value: mode === 'rename' ? originalName ?? '' : '',
      ...(originalName ? { originalName } : {}),
      ...(hosts ? { hosts: true } : {}),
    });
  }

  setGroupValue(value: string): void {
    const interaction = this.deps.getState().interaction;
    if (!interaction || interaction.type !== 'group-form') return;
    this.deps.update({ interaction: { ...interaction, value } });
  }

  submitGroupPrompt(): void {
    const interaction = this.deps.getState().interaction;
    if (!interaction || interaction.type !== 'group-form') return;
    this.finishInteraction({ text: interaction.value });
  }

  submitHostForm(): void {
    const { interaction } = this.deps.getState();
    if (interaction?.type !== 'host-form') return;
    const { mode, originalName, values } = interaction;
    this.cancelInteraction();
    this.deps.saveHostForm(mode, originalName, values);
  }

  hostFormNext(delta: number): void {
    const interaction = this.deps.getState().interaction;
    if (!interaction || interaction.type !== 'host-form') return;
    const keys = hostFormFields(interaction.values.auth, interaction.values.platform);
    const fieldIndex = Math.max(0, Math.min(keys.length - 1, interaction.fieldIndex + delta));
    this.deps.update({
      interaction: { ...interaction, fieldIndex },
    });
  }

  hostFormFocus(index: number): void {
    const interaction = this.deps.getState().interaction;
    if (!interaction || interaction.type !== 'host-form') return;
    const keys = hostFormFields(interaction.values.auth, interaction.values.platform);
    const fieldIndex = Math.max(0, Math.min(keys.length - 1, Math.trunc(index)));
    this.deps.update({
      interaction: { ...interaction, fieldIndex },
    });
  }

  /**
   * Cycle a list-valued host-form field. Returns true when the key was handled
   * so the caller does not also process it in the input.
   */
  hostFormCycleChoice(delta: number): boolean {
    const interaction = this.deps.getState().interaction;
    if (!interaction || interaction.type !== 'host-form') return false;
    const key = hostFormFields(interaction.values.auth, interaction.values.platform)[interaction.fieldIndex];
    if (key === 'auth') {
      const current = HOST_AUTH_OPTIONS.indexOf(interaction.values.auth as HostAuthOption);
      const start = current < 0 ? 0 : current;
      const index = (start + delta + HOST_AUTH_OPTIONS.length) % HOST_AUTH_OPTIONS.length;
      const auth = HOST_AUTH_OPTIONS[index]!;
      const values = { ...interaction.values, auth };
      if (auth === 'key' && !values.keyPath.trim() && interaction.keyOptions?.length) {
        values.keyPath = interaction.keyOptions[0]!;
      }
      this.deps.update({ interaction: { ...interaction, values } });
      return true;
    }
    if (key === 'platform') {
      const current = HOST_PLATFORM_OPTIONS.indexOf(interaction.values.platform as HostPlatform);
      const start = current < 0 ? 0 : current;
      const index = (start + delta + HOST_PLATFORM_OPTIONS.length) % HOST_PLATFORM_OPTIONS.length;
      const platform = HOST_PLATFORM_OPTIONS[index]!;
      const previousDefault = defaultShellForHost(interaction.values.platform as HostPlatform);
      // Follow the platform default until the operator chooses a shell explicitly.
      const followsDefault = !interaction.values.shell || interaction.values.shell === previousDefault;
      const shell = followsDefault ? (defaultShellForHost(platform) ?? '') : interaction.values.shell;
      const values = { ...interaction.values, platform, shell };
      const keys = hostFormFields(values.auth, values.platform);
      this.deps.update({
        interaction: {
          ...interaction,
          values,
          fieldIndex: Math.min(interaction.fieldIndex, keys.length - 1),
        },
      });
      return true;
    }
    if (key === 'shell') {
      const current = HOST_SHELL_OPTIONS.indexOf(interaction.values.shell as TargetShell);
      const start = current < 0 ? 0 : current;
      const index = (start + delta + HOST_SHELL_OPTIONS.length) % HOST_SHELL_OPTIONS.length;
      this.deps.update({
        interaction: {
          ...interaction,
          values: { ...interaction.values, shell: HOST_SHELL_OPTIONS[index]! },
        },
      });
      return true;
    }
    return false;
  }

  /**
   * Cycle the discovered private keys when the key-path field is focused.
   * Returns true when the key was handled.
   */
  hostFormKeyPathMove(delta: number): boolean {
    const interaction = this.deps.getState().interaction;
    if (!interaction || interaction.type !== 'host-form') return false;
    if (hostFormFields(interaction.values.auth, interaction.values.platform)[interaction.fieldIndex] !== 'keyPath') return false;
    const keyPath = nextKeyPath(interaction.keyOptions ?? [], interaction.values.keyPath, delta);
    if (keyPath === undefined) return false;
    this.deps.update({
      interaction: {
        ...interaction,
        values: { ...interaction.values, keyPath },
      },
    });
    return true;
  }

  hostFormSetValue(value: string): void {
    const interaction = this.deps.getState().interaction;
    if (!interaction || interaction.type !== 'host-form') return;
    const key = hostFormFields(interaction.values.auth, interaction.values.platform)[interaction.fieldIndex];
    if (!key || key === 'auth' || key === 'platform' || key === 'shell') return;
    if (interaction.values[key] === value) return;
    this.deps.update({
      interaction: { ...interaction, values: { ...interaction.values, [key]: value.replace(/\r?\n/g, ' ') } },
    });
  }

  /** Set a host-form list value from a mouse click, including selector fields. */
  hostFormChooseChoice(value: string): void {
    const interaction = this.deps.getState().interaction;
    if (!interaction || interaction.type !== 'host-form') return;
    const key = hostFormFields(interaction.values.auth, interaction.values.platform)[interaction.fieldIndex];
    if (key === 'auth') {
      const auth = value as HostAuthOption;
      const values = { ...interaction.values, auth };
      if (auth === 'key' && !values.keyPath.trim() && interaction.keyOptions?.length) {
        values.keyPath = interaction.keyOptions[0]!;
      }
      this.deps.update({ interaction: { ...interaction, values } });
      return;
    }
    if (key === 'platform') {
      const platform = value as HostPlatform;
      const previousDefault = defaultShellForHost(interaction.values.platform as HostPlatform);
      const followsDefault = !interaction.values.shell || interaction.values.shell === previousDefault;
      const shell = followsDefault ? (defaultShellForHost(platform) ?? '') : interaction.values.shell;
      const values = { ...interaction.values, platform, shell };
      const keys = hostFormFields(values.auth, values.platform);
      this.deps.update({
        interaction: {
          ...interaction,
          values,
          fieldIndex: Math.min(interaction.fieldIndex, keys.length - 1),
        },
      });
      return;
    }
    if (key === 'shell') {
      this.deps.update({
        interaction: {
          ...interaction,
          values: { ...interaction.values, shell: value as TargetShell },
        },
      });
      return;
    }
    this.hostFormSetValue(value);
  }
}
