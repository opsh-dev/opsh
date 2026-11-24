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
    const pending = controller.requestApproval(planRequest);

    expect(approvalForm(controller).draft).toBe('one\ntwo\nthree');
    controller.setApprovalDraft('one\nchanged\nthree');
    expect(approvalForm(controller).draft).toBe('one\nchanged\nthree');

    controller.respondApproval(true);
    await pending;
  });

  it('scrolls the decide view within bounds', async () => {
    const controller = new AppController();
    const pending = controller.requestApproval(planRequest);

    controller.scrollApprovalDetail(1, 2);
    expect(approvalForm(controller).detailScroll).toBe(1);

    controller.scrollApprovalDetail(100, 2);
    expect(approvalForm(controller).detailScroll).toBe(2);

    controller.scrollApprovalDetail(-100, 2);
    expect(approvalForm(controller).detailScroll).toBe(0);

    controller.setApprovalDetailScroll(1);
    expect(approvalForm(controller).detailScroll).toBe(1);

    controller.respondApproval(true);
    await pending;
  });
});
