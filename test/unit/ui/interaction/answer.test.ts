import { describe, expect, it } from 'vitest';
import { AppController } from '../../../../src/ui/AppController.js';
import type { Interaction } from '../../../../src/ui/interaction/types.js';
import type { ApprovalDecision, ApprovalRequest } from '../../../../src/core/types.js';

function approvalForm(controller: AppController): Extract<Interaction, { type: 'approval' }> {
  const interaction = controller.getSnapshot().interaction;
  if (!interaction || interaction.type !== 'approval') {
    throw new Error('expected an active approval');
  }
  return interaction;
}

function question(options?: string[]): ApprovalRequest {
  return {
    id: 'question-test',
    kind: 'question',
    title: 'Question from opsh',
    detail: 'Proceed?',
    hosts: [],
    ...(options ? { options } : {}),
  };
}

describe('answer prompt', () => {
  it('selects one of the provided options', async () => {
    const controller = new AppController();
    const pending = controller.dialogs.requestApproval(question(['yes', 'no']));
    const form = approvalForm(controller);
    expect(form.answerCustom).toBe(false);
    expect(form.answerIndex).toBe(0);

    controller.dialogs.answerMove(1);
    expect(approvalForm(controller).answerIndex).toBe(1);

    controller.dialogs.chooseAnswer();
    const decision: ApprovalDecision = await pending;
    expect(decision).toMatchObject({ approved: true, answer: 'no' });
  });

  it('wraps selection through the custom-answer entry', () => {
    const controller = new AppController();
    void controller.dialogs.requestApproval(question(['yes', 'no']));

    controller.dialogs.answerMove(-1);
    expect(approvalForm(controller).answerIndex).toBe(2);

    controller.dialogs.answerMove(1);
    expect(approvalForm(controller).answerIndex).toBe(0);
  });

  it('switches to a typed answer and submits it', async () => {
    const controller = new AppController();
    const pending = controller.dialogs.requestApproval(question(['yes', 'no']));

    controller.dialogs.answerMove(-1);
    controller.dialogs.chooseAnswer();
    expect(approvalForm(controller).answerCustom).toBe(true);
    expect(approvalForm(controller).answer).toBe('');

    controller.dialogs.setApprovalAnswer('something else');
    controller.dialogs.submitApprovalAnswer();
    const decision: ApprovalDecision = await pending;
    expect(decision).toMatchObject({ approved: true, answer: 'something else' });
  });

  it('returns to the choice list from custom input', () => {
    const controller = new AppController();
    void controller.dialogs.requestApproval(question(['yes', 'no']));

    controller.dialogs.answerMove(-1);
    controller.dialogs.chooseAnswer();
    controller.dialogs.setApprovalAnswer('draft');
    controller.dialogs.backToAnswerChoices();

    expect(approvalForm(controller).answerCustom).toBe(false);
    expect(approvalForm(controller).answer).toBe('');
  });

  it('starts in typed mode when no options are provided', async () => {
    const controller = new AppController();
    const pending = controller.dialogs.requestApproval(question());
    expect(approvalForm(controller).answerCustom).toBe(true);

    controller.dialogs.setApprovalAnswer('custom');
    controller.dialogs.submitApprovalAnswer();
    const decision: ApprovalDecision = await pending;
    expect(decision).toMatchObject({ approved: true, answer: 'custom' });
  });
});
