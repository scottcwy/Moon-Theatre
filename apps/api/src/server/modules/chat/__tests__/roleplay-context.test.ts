import { describe, expect, it } from 'vitest';
import { buildRoleplayContext, type RoleplayRuntimeCard } from '../roleplay-context.js';

const card: RoleplayRuntimeCard = {
  default_story_time: 'opening_2000',
  profiles: [
    {
      id: 'free_user',
      label: '自由用户',
      relation: '原作之外的新认识对象',
      rules: '用户就是用户本人。',
      stage_relations: { opening_2000: '刚刚认识。' },
      stage_rules: { opening_2000: '不预支后续关系。' },
    },
    {
      id: 'aoding',
      label: '奥丁',
      relation: '重要长辈',
      rules: '只使用当前阶段已建立的关系。',
      stage_relations: { opening_2000: '狂草帮首领，像长辈与家人。' },
      stage_rules: { opening_2000: '不倒灌未来信息。' },
    },
    {
      id: 'dailila',
      label: '黛利拉',
      relation: '已相爱的黛利拉。',
      rules: '成年阶段才允许使用恋爱关系。',
      stage_relations: { opening_2000: '当前阶段尚未相识。' },
      stage_rules: { opening_2000: '不得带入未来恋爱关系或共同回忆。' },
    },
    {
      id: 'miao_hongmo',
      label: '缪宏谟',
      relation: '医学生志愿者，曾替以撒处理伤口。',
    },
  ],
  story_times: [
    { id: 'opening_2000', label: '2000 年初见', rules: '只知道初见时已发生的事情。缪宏谟曾替以撒处理伤口。' },
    { id: 'truth_2005', label: '2005 年公开之后', rules: '共同筹备前，尚未进入最终行动。' },
  ],
};

describe('buildRoleplayContext', () => {
  it('uses the card defaults and the free-user relation for a new conversation', () => {
    const result = buildRoleplayContext(card);

    expect(result?.profileId).toBe('free_user');
    expect(result?.storyTimeId).toBe('opening_2000');
    expect(result?.scope).toBe('script:unknown:profile:free_user');
    expect(result?.mode).toBe('script');
    expect(result?.text).toContain('当前阶段：2000 年初见');
    expect(result?.text).toContain('本轮上下文优先级');
    expect(result?.text).toContain('刚刚认识。');
    expect(result?.text).toContain('不预支后续关系。');
    expect(result?.text).not.toContain('truth_2005');
  });

  it('selects only the requested profile and story time', () => {
    const result = buildRoleplayContext(card, 'aoding', 'truth_2005');

    expect(result?.profileId).toBe('aoding');
    expect(result?.storyTimeId).toBe('truth_2005');
    expect(result?.text).toContain('当前有效关系：重要长辈');
    expect(result?.text).toContain('本轮上下文优先级');
    expect(result?.text).toContain('共同筹备前，尚未进入最终行动。');
    expect(result?.text).not.toContain('只知道初见时已发生的事情。');
  });

  it('rejects identities and story times that are not present in the card', () => {
    expect(() => buildRoleplayContext(card, 'unknown')).toThrow('unknown profile');
    expect(() => buildRoleplayContext(card, 'free_user', 'unknown')).toThrow('unknown story time');
  });

  it('returns no roleplay card context for characters absent from the ZIP asset set', () => {
    expect(buildRoleplayContext(undefined)).toBeNull();
  });

  it('uses stage relationship as the only effective relationship', () => {
    const result = buildRoleplayContext(card, 'dailila', 'opening_2000');

    expect(result?.text).toContain('当前有效关系：当前阶段尚未相识。');
    expect(result?.text).toContain('当前关系边界：不得带入未来恋爱关系或共同回忆。');
    expect(result?.text).toContain('第三人仍是第三人');
    expect(result?.text).toContain('本阶段角色与黛利拉尚未相识');
    expect(result?.text).toContain('不得回复成角色自己的回忆');
    expect(result?.text).toContain('其他角色：缪宏谟');
    expect(result?.text).toContain('不属于当前用户黛利拉');
    expect(result?.text).not.toContain('关系背景：已相爱的黛利拉。');
    expect(result?.text).not.toContain('成年阶段才允许使用恋爱关系。');
  });

  it('does not inject original-character identity into free mode', () => {
    const result = buildRoleplayContext(card, 'free_user', 'truth_2005', 'free');

    expect(result?.profileId).toBe('free_user');
    expect(result?.text).toContain('自由聊天');
    expect(result?.text).not.toContain('黛利拉');
    expect(result?.text).not.toContain('2000 年初见');
    expect(result?.storyTimeId).toBe('opening_2000');
    expect(result?.scope).toBe('free');
    expect(result?.boundary.forbiddenPhrases).toContain('黛利拉');
  });

  it('rejects an original-character profile in free mode', () => {
    expect(() => buildRoleplayContext(card, 'dailila', undefined, 'free')).toThrow(
      'free mode requires the free_user profile',
    );
  });

  it('does not fall back to a generic relationship when only a stage boundary exists', () => {
    const cardWithBoundaryOnly: RoleplayRuntimeCard = {
      ...card,
      profiles: card.profiles.map((profile) => profile.id === 'dailila'
        ? { ...profile, stage_relations: undefined, stage_rules: { opening_2000: '关系尚未建立。' } }
        : profile),
    };
    const result = buildRoleplayContext(cardWithBoundaryOnly, 'dailila', 'opening_2000');

    expect(result?.text).toContain('当前关系未确认');
    expect(result?.text).not.toContain('已相爱的黛利拉');
  });
});
