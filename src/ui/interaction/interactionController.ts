import type { ApprovalDecision, ApprovalRequest } from '../../core/types.js';
import { discoverPrivateKeys, nextKeyPath } from '../../ssh/keys.js';
import type { Tone } from '../format.js';
import type { UIState } from '../state.js';
import {
  HOST_AUTH_OPTIONS,
  hostFormFields,
  type HostAuthOption,
  type HostFormValues,
} from '../hosts/hostForm.js';
import type { Interaction, InteractionResult, PendingInteraction } from './types.js';

export interface InteractionDeps {
  getState: () => UIState;
  update: (patch: Partial<UIState>) => void;
  notice: (text: string, tone?: Tone) => void;
  error: (text: string) => void;
  deleteHost: (name: string) => Promise<void>;
  deleteSession: (id: string, title: string) => Promise<boolean> | void;
  createGroup: (name: string) => void;
  renameGroup: (oldName: string, name: string) => void;
  deleteGroup: (name: string) => void;
  saveHostForm: (mode: 'add' | 'edit', originalName: string | undefined, values: HostFormValues) => void;
  getPrivateKeys: () => string[];
  setPrivateKeys: (keys: string[]) => void;
  isInitialized: () => boolean;
}

/**
 * Owns the modal interaction queue: approval and plan editing, confirmation
 * dialogs, secret prompts, and the host form. The queue is FIFO and only one
 * interaction is visible at a time.
 */
export class InteractionController {
  private interactions: PendingInteraction[] = [];
  private activeInteraction?: PendingInteraction;

  constructor(private readonly deps: InteractionDeps) {}

  enqueue(publicInteraction: Interaction, resolve: (result: InteractionResult) => void): void {
    const pending = { public: publicInteraction, resolve };
    if (this.activeInteraction) this.interactions.push(pending);
    else this.activate(pending);
  }

  /** Resolve every pending interaction as cancelled. Used on shutdown. */
  cancelAll(): void {
    for (const pending of [...this.interactions]) pending.resolve({ approved: false });
    this.interactions = [];
    if (this.activeInteraction) {
      this.activeInteraction.resolve({ approved: false });
      this.activeInteraction = undefined;
    }
  }

  private activate(pending: PendingInteraction): void {
    this.activeInteraction = pending;
    this.deps.update({
      interaction: pending.public,
    });
  }

  private finishInteraction(result: InteractionResult): void {
    const active = this.activeInteraction;
    this.activeInteraction = undefined;
    this.deps.update({ interaction: undefined });
    active?.resolve(result);
    const next = this.interactions.shift();
    if (next) this.activate(next);
  }

  async requestApproval(request: ApprovalRequest, signal?: AbortSignal): Promise<ApprovalDecision> {
    if (signal?.aborted) return { approved: false, source: 'user' };
    return new Promise<ApprovalDecision>((resolve) => {
      const draft = request.kind === 'plan' ? request.detail : '';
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
          const index = this.interactions.findIndex((item) => item.public === publicInteraction);
          if (index >= 0) {
            const [pending] = this.interactions.splice(index, 1);
            pending?.resolve({ approved: false });
          }
        }
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.enqueue(publicInteraction, (result) => {
        signal?.removeEventListener('abort', onAbort);
        resolve({
          approved: result.approved ?? false,
          source: 'user',
          ...(result.editedText ? { editedText: result.editedText } : {}),
          ...(result.answer !== undefined ? { answer: result.answer } : {}),
        });
      });
    });
  }

  respondApproval(approved: boolean): void {
    const interaction = this.deps.getState().interaction;
    if (!interaction || interaction.type !== 'approval') {
      this.deps.notice('No pending approval.', 'warn');
      return;
    }
    this.finishInteraction({
      approved,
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
        if (this.activeInteraction?.public === publicInteraction) this.finishInteraction({ secret: '' });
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
    const auth = existing?.auth;
    const values: HostFormValues = {
      name: existing?.name ?? '',
      address: existing?.address ?? '',
      port: String(existing?.port ?? 22),
      user: existing?.user ?? process.env.USER ?? '',
      auth: auth?.type ?? 'agent',
      keyPath: auth?.type === 'key' ? auth.keyPath : '',
      tags: existing?.tags.join(',') ?? '',
      group: existing?.group ?? defaults?.group ?? '',
      proxyJump: existing?.proxyJump ?? '',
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

  enqueueInteraction(interaction: Interaction): void {
    this.enqueue(interaction, (result) => {
      if (interaction.type === 'host-form' && result.form) {
        this.deps.saveHostForm(interaction.mode, interaction.originalName, result.form);
      }
      if (interaction.type === 'group-form' && result.text?.trim()) {
        if (interaction.mode === 'create') this.deps.createGroup(result.text);
        else if (interaction.originalName) this.deps.renameGroup(interaction.originalName, result.text);
      }
    });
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

  hostFormNext(delta: number): void {
    const interaction = this.deps.getState().interaction;
    if (!interaction || interaction.type !== 'host-form') return;
    const keys = hostFormFields(interaction.values.auth);
    const fieldIndex = Math.max(0, Math.min(keys.length - 1, interaction.fieldIndex + delta));
    this.deps.update({
      interaction: { ...interaction, fieldIndex },
    });
  }

  /**
   * Cycle the auth method when the auth field is focused. Returns true when
   * the key was handled so the caller does not also process it in the input.
   */
  hostFormCycleAuth(delta: number): boolean {
    const interaction = this.deps.getState().interaction;
    if (!interaction || interaction.type !== 'host-form') return false;
    if (hostFormFields(interaction.values.auth)[interaction.fieldIndex] !== 'auth') return false;
    const current = HOST_AUTH_OPTIONS.indexOf(interaction.values.auth as HostAuthOption);
    const start = current < 0 ? 0 : current;
    const index = (start + delta + HOST_AUTH_OPTIONS.length) % HOST_AUTH_OPTIONS.length;
    const auth = HOST_AUTH_OPTIONS[index]!;
    const values = { ...interaction.values, auth };
    if (auth === 'key' && !values.keyPath.trim() && interaction.keyOptions?.length) {
      values.keyPath = interaction.keyOptions[0]!;
    }
    this.deps.update({
      interaction: { ...interaction, values },
    });
    return true;
  }

  /**
   * Cycle the discovered private keys when the key-path field is focused.
   * Returns true when the key was handled.
   */
  hostFormKeyPathMove(delta: number): boolean {
    const interaction = this.deps.getState().interaction;
    if (!interaction || interaction.type !== 'host-form') return false;
    if (hostFormFields(interaction.values.auth)[interaction.fieldIndex] !== 'keyPath') return false;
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
    const key = hostFormFields(interaction.values.auth)[interaction.fieldIndex];
    if (!key || key === 'auth') return;
    if (interaction.values[key] === value) return;
    this.deps.update({
      interaction: { ...interaction, values: { ...interaction.values, [key]: value.replace(/\r?\n/g, ' ') } },
    });
  }
}
