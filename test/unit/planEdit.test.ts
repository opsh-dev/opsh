import { describe, expect, it } from 'vitest';
import { AppController } from '../../src/ui/AppController.js';
import type { Interaction } from '../../src/ui/types.js';
import type { ApprovalRequest } from '../../src/core/types.js';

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
  it('moves the cursor by line and column', async () => {
    const controller = new AppController();
    const pending = controller.requestApproval(planRequest);

    const interaction = approvalForm(controller);
    expect(interaction.draftCursor).toBe(13);

    controller.approvalDraftMoveLine(-1);
    expect(approvalForm(controller).draftCursor).toBe(7);

    controller.approvalDraftMoveLine(-1);
    expect(approvalForm(controller).draftCursor).toBe(3);

    controller.approvalDraftLineStart();
    expect(approvalForm(controller).draftCursor).toBe(0);

    controller.approvalDraftLineEnd();
    expect(approvalForm(controller).draftCursor).toBe(3);

    controller.approvalDraftMoveCursor(-1);
    expect(approvalForm(controller).draftCursor).toBe(2);

    controller.respondApproval(true);
    await pending;
  });

  it('inserts and deletes at the plan cursor', async () => {
    const controller = new AppController();
    const pending = controller.requestApproval(planRequest);

    controller.approvalDraftMoveLine(-1);
    controller.approvalDraftMoveLine(-1);
    controller.approvalDraftLineStart();
    controller.approvalDraftMoveCursor(2);
    controller.approvalDraftInsert('X');
    expect(approvalForm(controller).draft).toBe('onXe\ntwo\nthree');
    expect(approvalForm(controller).draftCursor).toBe(3);

    controller.approvalDraftBackspace();
    expect(approvalForm(controller).draft).toBe('one\ntwo\nthree');

    controller.approvalDraftDelete();
    expect(approvalForm(controller).draft).toBe('on\ntwo\nthree');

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

    controller.respondApproval(true);
    await pending;
  });
});
