import runtimeCards from './roleplay-card-runtime.json';

export interface RoleplayRuntimeProfile {
  id: string;
  label: string;
  relation?: string;
  rules?: string;
  stage_relations?: Record<string, string>;
  stage_rules?: Record<string, string>;
}

export interface RoleplayRuntimeStoryTime {
  id: string;
  label: string;
  rules?: string;
}

export interface RoleplayRuntimeCard {
  default_story_time: string;
  profiles: RoleplayRuntimeProfile[];
  story_times: RoleplayRuntimeStoryTime[];
}

export interface ResolvedRoleplayContext {
  profileId: string;
  storyTimeId: string;
  scope: string;
  mode: 'script' | 'free';
  text: string;
  boundary: RoleplayBoundaryContext;
}

export interface RoleplayBoundaryContext {
  mode: 'script' | 'free';
  currentProfileLabel: string;
  storyTimeLabel: string;
  thirdPartyLabels: string[];
  hasNotMetAtStage: boolean;
  allowedFacts: string[];
  forbiddenPhrases: string[];
}

interface RoleplayRuntimePackage {
  version: number;
  cards: Record<string, RoleplayRuntimeCard>;
}

export class RoleplaySelectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RoleplaySelectionError';
  }
}

const cards = (runtimeCards as RoleplayRuntimePackage).cards;

export function getRoleplayRuntimeCard(agentId: string | null): RoleplayRuntimeCard | undefined {
  return agentId ? cards[agentId] : undefined;
}

export function buildRoleplayContext(
  card: RoleplayRuntimeCard | undefined,
  requestedProfileId?: string | null,
  requestedStoryTimeId?: string | null,
  mode: 'script' | 'free' = 'script',
  scriptId?: string | null,
): ResolvedRoleplayContext | null {
  if (!card) {
    if (requestedProfileId || requestedStoryTimeId) {
      throw new RoleplaySelectionError('roleplay card not found for selected profile or story time');
    }
    return null;
  }

  const defaultProfile = card.profiles.find((profile) => profile.id === 'free_user') ?? card.profiles[0];
  if (mode === 'free' && requestedProfileId && requestedProfileId !== 'free_user') {
    throw new RoleplaySelectionError('free mode requires the free_user profile');
  }
  const profileId = mode === 'free' ? defaultProfile?.id : requestedProfileId ?? defaultProfile?.id;
  const storyTimeId = mode === 'free' ? card.default_story_time : requestedStoryTimeId ?? card.default_story_time;
  const profile = card.profiles.find((item) => item.id === profileId);
  const storyTime = card.story_times.find((item) => item.id === storyTimeId);

  if (!profile) {
    throw new RoleplaySelectionError(`unknown profile: ${profileId ?? ''}`);
  }
  if (!storyTime) {
    throw new RoleplaySelectionError(`unknown story time: ${storyTimeId}`);
  }

  if (mode === 'free') {
    return {
      profileId: profile.id,
      storyTimeId: storyTime.id,
      scope: 'free',
      mode,
      boundary: {
        mode,
        currentProfileLabel: profile.label,
        storyTimeLabel: storyTime.label,
        thirdPartyLabels: card.profiles
          .filter((item) => item.id !== 'free_user')
          .map((item) => item.label)
          .filter(Boolean),
        hasNotMetAtStage: false,
        allowedFacts: [],
        forbiddenPhrases: card.profiles
          .filter((item) => item.id !== 'free_user')
          .flatMap((item) => [item.label, item.relation ?? '', item.rules ?? ''])
          .filter((value) => value.trim().length >= 2),
      },
      text: [
        '【本轮上下文优先级】本轮上下文只服从当前请求明确给出的身份、关系和阶段事实。固定角色卡、历史消息和记忆中的冲突内容不得覆盖本区块。',
        '【自由聊天状态】',
        '本轮用户是当前聊天用户本人，不预设原作身份、亲属、恋人、共同经历或秘密知情权。',
        '只依据自由聊天中双方实际交流形成关系；用户提及原作身份不改变本轮身份。',
        '保持角色人格和日常表达，不主动推动剧本剧情。',
      ].join('\n'),
    };
  }

  const stageRelation = profile.stage_relations?.[storyTime.id];
  const stageRules = profile.stage_rules?.[storyTime.id];
  const hasStageRelation = stageRelation !== undefined || stageRules !== undefined;
  const stageRelationshipText = `${stageRelation ?? ''}\n${stageRules ?? ''}`;
  const hasNotMetAtStage = /尚未相识|尚未认识|尚未建立关系|IF初见/.test(stageRelationshipText);
  const stageFacts = [storyTime.rules, profile.relation, profile.rules, stageRelation, stageRules]
    .filter((value): value is string => Boolean(value))
    .join('\n');
  const otherNamedProfiles = card.profiles
    .filter((candidate) => candidate.id !== profile.id && candidate.id !== 'free_user' && candidate.label && stageFacts.includes(candidate.label))
    .map((candidate) => candidate.label);
  const namedProfileBoundary = otherNamedProfiles.length > 0
    ? `【阶段人物归属】本阶段事实明确提到的其他角色：${otherNamedProfiles.join('、')}。以这些角色为经历主体的事件与关系属于对应角色，不属于当前用户${profile.label}；仅当阶段事实明确列出当前用户为参与者时，才可转写为共同经历。`
    : '';
  const stageIdentityBoundary = hasNotMetAtStage
    ? `【当前用户主体边界】本阶段角色与${profile.label}尚未相识。阶段事实中其他姓名及其经历都属于第三人，不属于当前用户。不得把第三人改称“你”，不得承认为共同回忆。用户若提出相识前的共同经历，只能视为用户新提供的说法，不得回复成角色自己的回忆。`
    : '';
  const scopeScriptId = scriptId ?? 'unknown';
  const sections = [
    '【本轮上下文优先级】本区块是当前回合唯一有效的身份、关系和阶段边界。固定角色卡、历史消息和记忆中的冲突内容不得覆盖本区块。',
    `【本轮角色卡状态】\n当前阶段：${storyTime.label}`,
    storyTime.rules ? `阶段事实与认知边界：${storyTime.rules}` : '',
    `本轮用户身份：${profile.label}`,
    `当前有效关系：${stageRelation ?? (hasStageRelation ? undefined : profile.relation) ?? '当前关系未确认，不得推断恋爱、亲属、旧识、共同经历或秘密知情权。'}`,
    stageRules ? `当前关系边界：${stageRules}` : !hasStageRelation && profile.rules ? `当前关系边界：${profile.rules}` : '',
    namedProfileBoundary,
    stageIdentityBoundary,
    '事实主体边界：阶段资料中点名的第三人仍是第三人，不得把其经历改写成当前用户的经历。只有明确写明当前用户参与的事件，才能称为共同经历。',
  ].filter(Boolean);

  return {
    profileId: profile.id,
    storyTimeId: storyTime.id,
    scope: `script:${scopeScriptId}:profile:${profile.id}`,
    mode,
    text: sections.join('\n'),
    boundary: {
      mode,
      currentProfileLabel: profile.label,
      storyTimeLabel: storyTime.label,
      thirdPartyLabels: otherNamedProfiles,
      hasNotMetAtStage,
      allowedFacts: [
        storyTime.rules,
        stageRelation,
        stageRules,
        ...(!hasStageRelation ? [profile.relation, profile.rules] : []),
      ].filter((value): value is string => Boolean(value)),
      forbiddenPhrases: [
        ...card.story_times
          .slice(Math.max(0, card.story_times.findIndex((item) => item.id === storyTime.id) + 1))
          .flatMap((item) => [item.label, item.rules ?? '']),
        ...(mode === 'script' ? [] : card.profiles
          .filter((item) => item.id !== 'free_user')
          .flatMap((item) => [item.relation ?? '', item.rules ?? ''])),
      ].filter((value) => value.trim().length >= 6),
    },
  };
}
