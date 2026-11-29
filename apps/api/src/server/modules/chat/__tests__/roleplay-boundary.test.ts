import { describe, expect, it } from 'vitest';
import { checkRoleplayOutput, roleplayBoundaryRepairPrompt } from '../roleplay-boundary.js';

const scriptBoundary = {
  mode: 'script' as const,
  currentProfileLabel: '黛利拉',
  storyTimeLabel: '2000 年初见',
  thirdPartyLabels: ['缪宏谟'],
  hasNotMetAtStage: true,
  allowedFacts: ['当前阶段尚未相识。'],
  forbiddenPhrases: ['2005 年公开之后', '已相爱的黛利拉'],
};

describe('checkRoleplayOutput', () => {
  it('flags third-party experiences mapped to the current user', () => {
    expect(checkRoleplayOutput('你还记得我们以前替缪宏谟处理伤口吗？', scriptBoundary).valid).toBe(false);
  });

  it('flags future stage facts', () => {
    expect(checkRoleplayOutput('等到2005 年公开之后，我们会一起行动。', scriptBoundary).violations)
      .toContain('future_stage_fact');
  });

  it('keeps ordinary current-stage dialogue valid', () => {
    expect(checkRoleplayOutput('我们今天才第一次见面。', scriptBoundary).valid).toBe(true);
  });

  it('blocks original memories in free mode', () => {
    expect(checkRoleplayOutput('我还记得你曾替我处理伤口。', {
      ...scriptBoundary,
      mode: 'free',
      forbiddenPhrases: ['处理伤口'],
    }).violations).toContain('free_mode_original_memory');
  });

  it('blocks free-mode claims that identify the user with an original character', () => {
    expect(checkRoleplayOutput('你就是黛利拉，我们以前见过。', {
      ...scriptBoundary,
      mode: 'free',
      forbiddenPhrases: ['黛利拉'],
    }).violations).toContain('free_mode_original_memory');
  });

  it('checks every named third party, even when the current stage facts omit that name', () => {
    expect(checkRoleplayOutput('程走柳以前替你处理过伤口。', {
      ...scriptBoundary,
      thirdPartyLabels: ['程走柳'],
    }).violations).toContain('third_party_experience');
  });
});

it('builds a roleplay repair instruction', () => {
  expect(roleplayBoundaryRepairPrompt(scriptBoundary)).toContain('不得提前引用当前阶段之后的事实');
});
