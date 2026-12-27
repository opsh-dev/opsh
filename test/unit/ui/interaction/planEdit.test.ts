import { describe, expect, it } from 'vitest';
import { AppController } from '../../../../src/ui/AppController.js';
import type { Interaction } from '../../../../src/ui/interaction/types.js';
import type { ApprovalRequest } from '../../../../src/core/types.js';

function approvalForm(controller: AppController): Extract<Interaction, { type: 'approval' }> {
  const interaction = controller.getSnapshot().interaction;
  if (!interaction || interaction.type !== 'approval') {
    throw new Error('expected an active approval');
  }
  return interaction;
}

const planRequest: ApprovalRequest = {
  id: 'approval-test',
  kind: 'plan',
  title: 'Approve plan?',
  detail: 'one\ntwo\nthree',
  hosts: [],
};

describe('plan editing', () => {
  it('replaces the draft from the native textarea', async () => {
    const controller = new AppController();
    const pending = controller.dialogs.requestApproval(planRequest);

    expect(approvalForm(controller).draft).toBe('one\ntwo\nthree');
    controller.dialogs.setApprovalDraft('one\nchanged\nthree');
    expect(approvalForm(controller).draft).toBe('one\nchanged\nthree');

    controller.dialogs.respondApproval(true);
    await pending;
  });

  it('approves the listed commands only when the plan is not edited', async () => {
    const controller = new AppController();
    const request = { ...planRequest, command: 'one', detail: 'commands\n\nPlan:\none', taskGrant: ['id (web-01)'] };
    const approved = controller.dialogs.requestApproval(request);
    expect(approvalForm(controller).draft).toBe('one');
    controller.dialogs.respondApproval(true);
    expect(await approved).toEqual({ approved: true, source: 'user', forTask: true });

    const edited = controller.dialogs.requestApproval(request);
    controller.dialogs.setApprovalMode('edit-plan');
    controller.dialogs.setApprovalDraft('two');
    controller.dialogs.submitApprovalAnswer();
    expect(await edited).toEqual({ approved: true, source: 'user', editedText: 'two' });
  });

  it('approves the listed steps of a rolling runbook with a plain approval', async () => {
    const controller = new AppController();
    const request: ApprovalRequest = { ...planRequest, kind: 'runbook', title: 'Run runbook?', hosts: ['web-01'] };
    const rolling = controller.dialogs.requestApproval({ ...request, taskGrant: ['id (web-01)'] });
    controller.dialogs.respondApproval(true);
    expect(await rolling).toEqual({ approved: true, source: 'user', forTask: true });

    const ordinary = controller.dialogs.requestApproval(request);
    controller.dialogs.respondApproval(true);
    expect(await ordinary).toEqual({ approved: true, source: 'user' });
  });

  it('edits and returns runbook-save review YAML', async () => {
    const controller = new AppController();
    const pending = controller.dialogs.requestApproval({
      id: 'runbook-save-test',
      kind: 'runbook-save',
      title: 'Save runbook?',
      detail: 'Review\n\nversion: 2',
      hosts: ['local'],
      command: 'version: 2\nsteps: []',
    });
    expect(approvalForm(controller).draft).toBe('version: 2\nsteps: []');
    controller.dialogs.setApprovalMode('edit-plan');
    controller.dialogs.setApprovalDraft('version: 2\nname: Edited');
    controller.dialogs.submitApprovalAnswer();
    expect(await pending).toEqual({
      approved: true,
      source: 'user',
      editedText: 'version: 2\nname: Edited',
    });
  });

  it('scrolls the decide view within bounds', async () => {
    const controller = new AppController();
    const pending = controller.dialogs.requestApproval(planRequest);

    controller.dialogs.scrollApprovalDetail(1, 2);
    expect(approvalForm(controller).detailScroll).toBe(1);

    controller.dialogs.scrollApprovalDetail(100, 2);
    expect(approvalForm(controller).detailScroll).toBe(2);

    controller.dialogs.scrollApprovalDetail(-100, 2);
    expect(approvalForm(controller).detailScroll).toBe(0);

    controller.dialogs.setApprovalDetailScroll(1);
    expect(approvalForm(controller).detailScroll).toBe(1);

    controller.dialogs.respondApproval(true);
    await pending;
  });
});
