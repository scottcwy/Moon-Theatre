import type { RoleplayBoundaryContext } from './roleplay-context.js';

export type RoleplayBoundaryViolation =
  | 'third_party_experience'
  | 'future_stage_fact'
  | 'free_mode_original_memory';

export interface RoleplayBoundaryCheck {
  valid: boolean;
  violations: RoleplayBoundaryViolation[];
}

const SHARED_EXPERIENCE_PATTERN = /(?:你我|我们|咱们|你)(?:曾经|以前|那时|当年|还记得|一起|替|帮)/;
const ORIGINAL_IDENTITY_PATTERN = /(?:你|我)(?:就是|是|叫|作为)/;

export function checkRoleplayOutput(text: string, boundary: RoleplayBoundaryContext): RoleplayBoundaryCheck {
  const violations = new Set<RoleplayBoundaryViolation>();
  if (boundary.mode === 'free') {
    const originalCharacterMentioned = boundary.thirdPartyLabels.some((label) => text.includes(label));
    if (boundary.forbiddenPhrases.some((phrase) => text.includes(phrase))
      || (originalCharacterMentioned && (SHARED_EXPERIENCE_PATTERN.test(text) || ORIGINAL_IDENTITY_PATTERN.test(text)))) {
      violations.add('free_mode_original_memory');
    }
  } else {
    if (boundary.thirdPartyLabels.some((label) => text.split(/[。！？!?\n]/).some((sentence) =>
      sentence.includes(label) && /曾经|以前|那时|当年|还记得|一起|替|帮/.test(sentence)))) {
      violations.add('third_party_experience');
    }
    if (boundary.hasNotMetAtStage && /(我们|咱们|你我)(?:曾经|以前|当年|一起|还记得)/.test(text)) {
      violations.add('third_party_experience');
    }
    if (boundary.forbiddenPhrases.some((phrase) => text.includes(phrase))) {
      violations.add('future_stage_fact');
    }
  }
  return { valid: violations.size === 0, violations: [...violations] };
}

export function roleplayBoundaryRepairPrompt(boundary: RoleplayBoundaryContext): string {
  const identity = boundary.mode === 'free'
    ? '这是自由模式。用户是现实中的聊天对象，不是原作角色。'
    : `当前用户身份是“${boundary.currentProfileLabel}”，阶段是“${boundary.storyTimeLabel}”。`;
  return [
    '【回复边界修正】上一版回复越过了当前角色卡边界，请完整重写。',
    identity,
    '不得把第三人的经历改写成用户经历，不得提前引用当前阶段之后的事实。',
    boundary.mode === 'free' ? '不得调用原作共同回忆、原作身份或未在本轮形成的关系。' : '',
    '只输出角色自然说话的最终回复，不解释修正过程。',
  ].filter(Boolean).join('\n');
}
