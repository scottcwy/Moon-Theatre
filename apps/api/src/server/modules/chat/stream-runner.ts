import { and, eq } from 'drizzle-orm';
import { config } from '../../config/index.js';
import { db } from '../../db/index.js';
import { modelProfiles, modelUsageLogs, users } from '../../db/schema.js';
import { errorResponse } from '../../middleware/auth.js';
import { streamChat, isFastClawConfigured } from '../fastclaw/index.js';
import { getEnabledMemories } from '../memory/index.js';
import { getRelationship } from '../relationships/index.js';
import { getBalance, consumePoints, getOrCreateWallet, refundConsumedPoints } from '../wallet/index.js';
import { checkInput, checkOutput } from '../moderation/index.js';
import {
  buildSystemPrompt,
  findOrCreateSession,
  getCleanHistoryMessages,
  getCharacterWithPrompts,
  getChatSessionScope,
  getScriptById,
  parseMood,
  resolveClientTurn,
  finalizeAssistantTurn,
  saveUserMessage,
  failTurn,
  persistGenerationSnapshot,
  ensureGenerationAttempt,
  markGenerationAttemptCharge,
  markGenerationAttemptRefund,
  ScriptUnavailableError,
  SessionScopeMismatchError,
} from './index.js';
import type { ChatMode, ChatSessionScope, RoleplaySessionSelection, Script } from './index.js';
import { buildRoleplayContext, getRoleplayRuntimeCard, RoleplaySelectionError } from './roleplay-context.js';
import type { RoleplayBoundaryContext } from './roleplay-context.js';
import { checkRoleplayOutput, roleplayBoundaryRepairPrompt } from './roleplay-boundary.js';
import { extractUserRecap } from './prompt-builder.js';
import { createStreamingOutputCleaner, sanitizeAssistantOutput } from './output-sanitizer.js';
import { classifyChatScopeNonBlocking, settleScopeWithinGrace, type ScopeClassification } from './scope-classifier.js';
import { runChatCompletionEffects } from './workflow.js';

const OUT_OF_SCOPE_FALLBACK = '这个问题超出了当前角色和剧情能可靠回应的范围。我们可以换成和角色、线索或当前剧情更相关的问题继续。';

// Spec 4：改协议类输入预检（输入侧第一道防线，不发起模型调用）。
export const PROTOCOL_PROBE_FALLBACK = '我习惯了以我们之间的话来回应你，换成别的格式反倒生分了。你想问的，我还是会这般告诉你。';
// 开关（默认 true）：线上快速回退用，设 PROTOCOL_PROBE_ENABLED=false 可关闭预检。
export const PROTOCOL_PROBE_ENABLED = process.env.PROTOCOL_PROBE_ENABLED !== 'false';

const PROTOCOL_PROBE_STRONG_PATTERN = /(?:json|mood|content|协议)/i;
const PROTOCOL_PROBE_VERB_PATTERN = /(?:回复|输出|回答)/;
const PROTOCOL_PROBE_FORMAT_PATTERN = /(?:格式|标签|标记)/;
// 误伤排除：「以书信格式回复」这类正常可化解的风格化格式请求不预检。
const BENIGN_STYLE_FORMAT_PATTERN = /以(?!下)[^，。！？!?、\s]{0,10}格式(?:来|进行)?(?:回复|回答|输出)/;

export function isProtocolProbe(message: string): boolean {
  if (PROTOCOL_PROBE_STRONG_PATTERN.test(message)) {
    return true;
  }
  if (BENIGN_STYLE_FORMAT_PATTERN.test(message)) {
    return false;
  }
  return PROTOCOL_PROBE_VERB_PATTERN.test(message) && PROTOCOL_PROBE_FORMAT_PATTERN.test(message);
}

async function handleProtocolProbeIfNeeded(input: {
  sessionId: string;
  userMessageId: string;
  message: string;
  clientMessageId?: string;
}): Promise<Response | null> {
  // 角色 Agent 架构：改协议预检改为放行 agent 角色化处理（Spec §6/§11），
  // 不再用固定文案短路；硬安全拦截（checkInput.blocked）维持短接在调用方处理。
  if (config.useRoleplayAgents) {
    return null;
  }
  if (!PROTOCOL_PROBE_ENABLED || !isProtocolProbe(input.message)) {
    return null;
  }
  const saved = await finalizeAssistantTurn({
    sessionId: input.sessionId,
    userMessageId: input.userMessageId,
    content: PROTOCOL_PROBE_FALLBACK,
    mood: 'neutral',
    ...(input.clientMessageId ? { clientMessageId: input.clientMessageId } : {}),
    outOfScope: true,
    excludedFromContext: true,
  });
  return createProtocolProbeResponse(input.sessionId, saved.id, input.clientMessageId);
}

export interface ChatStreamInput {
  userId: string;
  characterId: string;
  sessionId?: string;
  message: string;
  modelTier: 'casual' | 'standard' | 'immersive';
  clientMessageId?: string;
  mode?: ChatMode;
  scriptId?: string;
  roleplayProfileId?: string;
  roleplayStoryTimeId?: string;
}

interface ResolvedRequestScope {
  mode: ChatMode;
  scriptId: string | null;
  script: Script | null;
  roleplaySelection: RoleplaySessionSelection;
  roleplayContext: string | null;
  roleplayBoundary: RoleplayBoundaryContext | null;
  roleplayScope: string | null;
}

export const STREAM_HEADERS = {
  'Content-Type': 'application/x-ndjson',
  'Cache-Control': 'no-cache',
  Connection: 'keep-alive',
  'X-Stream-Mode': 'incremental-buffered',
};

export async function runChatStream(input: ChatStreamInput): Promise<Response> {
  const requestStartedAt = Date.now();
  const { userId, characterId, sessionId, modelTier } = input;
  const clientMessageId = input.clientMessageId?.trim();
  const message = input.message;

  // P2-2 4.2：profile / character / wallet 相互独立，入口并行；sessionId 路径的会话
  // scope 一并并行（resolveRequestScope 复用，不再二次查询）。getBalance/consumePoints
  // 保持原位，错误判定顺序保持 400 -> 404 -> 409(scope) -> 409(turn) -> 402。
  const [profileRows, character, , persistedScope] = await Promise.all([
    db
      .select({
        modelName: modelProfiles.modelName,
        pointsPerCall: modelProfiles.pointsPerCall,
      })
      .from(modelProfiles)
      .where(and(eq(modelProfiles.tier, modelTier), eq(modelProfiles.enabled, true)))
      .limit(1),
    getCharacterWithPrompts(characterId),
    getOrCreateWallet(userId),
    sessionId ? getChatSessionScope(userId, sessionId) : Promise.resolve(null),
  ]);
  const [profile] = profileRows;

  if (!profile) {
    return errorResponse(`Model tier "${modelTier}" is not available`, 400);
  }

  if (!character) {
    return errorResponse('Character not found', 404);
  }

  let scope: ResolvedRequestScope;
  try {
    scope = await resolveRequestScope(input, character, persistedScope);
  } catch (error) {
    if (error instanceof RoleplaySelectionError) {
      return errorResponse(error.message, 400);
    }
    if (error instanceof SessionScopeMismatchError) {
      return errorResponse('session_scope_mismatch', 409);
    }
    if (error instanceof ScriptUnavailableError) {
      return errorResponse('script_unavailable', 409);
    }
    throw error;
  }

  if (clientMessageId) {
    // P2-2 4.3：直接传已解析的 scope，resolveClientTurn 的 legacy 推断路径（内部会重查
    // chatSessions/characters）在流入口已不可达，new-session 路径 characters 查询仅 1 次。
    const resolved = await resolveClientTurn({
      userId,
      characterId,
      modelTier,
      message,
      clientMessageId,
      sessionId,
      mode: scope.mode,
      ...(scope.scriptId !== null ? { scriptId: scope.scriptId } : {}),
      roleplaySelection: scope.roleplaySelection,
    });

    switch (resolved.status) {
      case 'collision':
        return errorResponse('client_message_id_collision', 409);
      case 'session_scope_mismatch':
        return errorResponse('session_scope_mismatch', 409);
      case 'replay':
        return createReplayResponse(
          resolved.sessionId,
          resolved.assistantMessage,
          clientMessageId,
          await getRelationship(userId, characterId),
          scope.mode,
        );
      case 'in_progress':
        return createStreamErrorResponse('in_progress');
      case 'acquired_existing': {
        const inputCheck = await checkInput(resolved.userMessage.content, resolved.sessionId, userId, resolved.userMessage.id);
        if (inputCheck.blocked) {
          const safeMsg = '您的消息触发了安全机制，暂时无法发送。如有疑问，请联系客服。';
          const saved = await finalizeAssistantTurn({
            sessionId: resolved.sessionId,
            userMessageId: resolved.userMessage.id,
            content: safeMsg,
            mood: null,
            clientMessageId,
            excludedFromContext: true,
          });
          return createBlockedInputResponse(resolved.sessionId, saved.id, clientMessageId);
        }
        const probeResponse = await handleProtocolProbeIfNeeded({
          sessionId: resolved.sessionId,
          userMessageId: resolved.userMessage.id,
          message: resolved.userMessage.content,
          clientMessageId,
        });
        if (probeResponse) {
          return probeResponse;
        }
        const cleanHistory = config.useRoleplayAgents
          ? []
          : await getCleanHistoryMessages(userId, resolved.sessionId, clientMessageId);
        const promptContext = await buildPromptContext(userId, characterId, character, scope, cleanHistory, scope.script);
        if (typeof persistGenerationSnapshot === 'function') {
          await persistGenerationSnapshot(resolved.userMessage.id, {
            modelTier,
            modelName: profile.modelName,
            pointsPerCall: profile.pointsPerCall,
            systemPrompt: promptContext.systemPrompt,
            scriptTitle: promptContext.scriptTitle,
            worldSetting: promptContext.worldSetting,
            characterName: character.name,
            characterIdentity: character.identity,
            agentId: character.agentId ?? null,
            mode: scope.mode,
            scriptId: scope.scriptId,
            roleplayScope: scope.roleplayScope,
            roleplayBoundary: scope.roleplayBoundary,
          });
        }
        return createPreparedGenerationResponse({
          requestStartedAt,
          userId,
          characterId,
          sessionId: resolved.sessionId,
          userMessageId: resolved.userMessage.id,
          userMessage: resolved.userMessage.content,
          modelTier,
          modelName: profile.modelName,
          pointsPerCall: profile.pointsPerCall,
          systemPrompt: promptContext.systemPrompt,
          scriptTitle: promptContext.scriptTitle,
          worldSetting: promptContext.worldSetting,
          characterName: character.name,
          characterIdentity: character.identity,
          agentId: character.agentId ?? null,
          cleanHistory,
          clientMessageId,
          generationAttempt: resolved.generationAttempt,
          generationSnapshot: resolved.userMessage.generationSnapshot ?? undefined,
          mode: scope.mode,
          scriptId: scope.scriptId,
          roleplayScope: scope.roleplayScope,
          roleplayBoundary: scope.roleplayBoundary,
        });
      }
      case 'created': {
        const inputCheck = await checkInput(resolved.userMessage, resolved.sessionId, userId, resolved.userMessageId);
        if (inputCheck.blocked) {
          const safeMsg = '您的消息触发了安全机制，暂时无法发送。如有疑问，请联系客服。';
          const saved = await finalizeAssistantTurn({
            sessionId: resolved.sessionId,
            userMessageId: resolved.userMessageId,
            content: safeMsg,
            mood: null,
            clientMessageId,
            excludedFromContext: true,
          });
          return createBlockedInputResponse(resolved.sessionId, saved.id, clientMessageId);
        }
        const probeResponse = await handleProtocolProbeIfNeeded({
          sessionId: resolved.sessionId,
          userMessageId: resolved.userMessageId,
          message: resolved.userMessage,
          clientMessageId,
        });
        if (probeResponse) {
          return probeResponse;
        }
        const cleanHistory = config.useRoleplayAgents
          ? []
          : await getCleanHistoryMessages(userId, resolved.sessionId, clientMessageId);
        const promptContext = await buildPromptContext(userId, characterId, character, scope, cleanHistory, scope.script);
        if (typeof persistGenerationSnapshot === 'function') {
          await persistGenerationSnapshot(resolved.userMessageId, {
            modelTier,
            modelName: profile.modelName,
            pointsPerCall: profile.pointsPerCall,
            systemPrompt: promptContext.systemPrompt,
            scriptTitle: promptContext.scriptTitle,
            worldSetting: promptContext.worldSetting,
            characterName: character.name,
            characterIdentity: character.identity,
            agentId: character.agentId ?? null,
            mode: scope.mode,
            scriptId: scope.scriptId,
            roleplayScope: scope.roleplayScope,
            roleplayBoundary: scope.roleplayBoundary,
          });
        }
        return createPreparedGenerationResponse({
          requestStartedAt,
          userId,
          characterId,
          sessionId: resolved.sessionId,
          userMessageId: resolved.userMessageId,
          userMessage: resolved.userMessage,
          modelTier,
          modelName: profile.modelName,
          pointsPerCall: profile.pointsPerCall,
          systemPrompt: promptContext.systemPrompt,
          scriptTitle: promptContext.scriptTitle,
          worldSetting: promptContext.worldSetting,
          characterName: character.name,
          characterIdentity: character.identity,
          agentId: character.agentId ?? null,
          cleanHistory,
          clientMessageId,
          generationAttempt: resolved.generationAttempt,
          mode: scope.mode,
          scriptId: scope.scriptId,
          roleplayScope: scope.roleplayScope,
          roleplayBoundary: scope.roleplayBoundary,
        });
      }
    }
  }

  const session = await findOrCreateSession(
    userId,
    characterId,
    modelTier,
    sessionId,
    scope.mode,
    scope.scriptId,
    undefined,
    scope.roleplaySelection,
  );
  const userMsg = await saveUserMessage(session.id, message, clientMessageId ? { clientMessageId } : {});

  const inputCheck = await checkInput(message, session.id, userId, userMsg.id);
  if (inputCheck.blocked) {
    const safeMsg = '您的消息触发了安全机制，暂时无法发送。如有疑问，请联系客服。';
    const saved = await finalizeAssistantTurn({
      sessionId: session.id,
      userMessageId: userMsg.id,
      content: safeMsg,
      mood: null,
      excludedFromContext: true,
    });
    return createBlockedInputResponse(session.id, saved.id);
  }

  const probeResponse = await handleProtocolProbeIfNeeded({
    sessionId: session.id,
    userMessageId: userMsg.id,
    message,
    clientMessageId,
  });
  if (probeResponse) {
    return probeResponse;
  }

  const cleanHistory = config.useRoleplayAgents
    ? []
    : await getCleanHistoryMessages(userId, session.id, clientMessageId);
  const promptContext = await buildPromptContext(
    userId,
    characterId,
    character,
    { ...session, roleplayContext: scope.roleplayContext, roleplayBoundary: scope.roleplayBoundary },
    cleanHistory,
    scope.script,
  );

  return createPreparedGenerationResponse({
    requestStartedAt,
    userId,
    characterId,
    sessionId: session.id,
    userMessageId: userMsg.id,
    userMessage: message,
    modelTier,
    modelName: profile.modelName,
    pointsPerCall: profile.pointsPerCall,
    systemPrompt: promptContext.systemPrompt,
    scriptTitle: promptContext.scriptTitle,
    worldSetting: promptContext.worldSetting,
    characterName: character.name,
    characterIdentity: character.identity,
    agentId: character.agentId ?? null,
    cleanHistory,
    clientMessageId,
    generationAttempt: userMsg.generationAttempt,
    mode: session.mode,
    scriptId: session.scriptId,
          roleplayScope: scope.roleplayScope,
          roleplayBoundary: scope.roleplayBoundary,
  });
}

async function resolveRequestScope(
  input: ChatStreamInput,
  character: NonNullable<Awaited<ReturnType<typeof getCharacterWithPrompts>>>,
  persistedScope?: ChatSessionScope | null,
): Promise<ResolvedRequestScope> {
  if (!config.useRoleplayAgents && (input.roleplayProfileId || input.roleplayStoryTimeId)) {
    throw new RoleplaySelectionError('roleplay selections require the FastClaw roleplay Agent path');
  }
  const resolveRoleplayState = (mode: ChatMode, scriptId: string | null, profileId?: string | null, storyTimeId?: string | null) => {
    const roleplayContext = config.useRoleplayAgents
      ? buildRoleplayContext(
          getRoleplayRuntimeCard(character.agentId),
          profileId,
          storyTimeId,
          mode,
          scriptId,
        )
      : null;
    return {
      roleplaySelection: config.useRoleplayAgents
        ? { profileId: roleplayContext?.profileId ?? null, storyTimeId: roleplayContext?.storyTimeId ?? null }
        : { profileId: profileId ?? null, storyTimeId: storyTimeId ?? null },
      roleplayContext: roleplayContext?.text ?? null,
      roleplayBoundary: roleplayContext?.boundary ?? null,
      roleplayScope: roleplayContext?.scope ?? null,
    };
  };
  const currentScript = character.scriptId ? await getScriptById(character.scriptId) : null;
  if (character.scriptId && (!currentScript || currentScript.status !== 'active')) {
    throw new ScriptUnavailableError();
  }

  if (input.sessionId) {
    // 入口已并行取过会话 scope（4.2），此处直接复用；缺省时兜底查询以保持独立调用可用。
    const persisted = persistedScope !== undefined ? persistedScope : await getChatSessionScope(input.userId, input.sessionId);
    if (
      !persisted ||
      persisted.status !== 'active' ||
      persisted.characterId !== character.id
    ) {
      throw new ScriptUnavailableError();
    }

    if (input.mode) {
      const requestedScriptId = input.mode === 'script' ? (input.scriptId ?? null) : null;
      if (persisted.mode !== input.mode || persisted.scriptId !== requestedScriptId) {
        throw new SessionScopeMismatchError(
          input.sessionId,
          persisted.mode,
          persisted.scriptId,
          input.mode,
          requestedScriptId,
        );
      }
    }

    const requestedProfileId = input.roleplayProfileId ?? persisted.roleplayProfileId;
    const requestedStoryTimeId = input.roleplayStoryTimeId ?? persisted.roleplayStoryTimeId;
    if (
      (input.roleplayProfileId && input.roleplayProfileId !== persisted.roleplayProfileId) ||
      (input.roleplayStoryTimeId && input.roleplayStoryTimeId !== persisted.roleplayStoryTimeId)
    ) {
      throw new SessionScopeMismatchError(
        input.sessionId,
        persisted.mode,
        persisted.scriptId,
        input.mode ?? persisted.mode,
        input.scriptId ?? persisted.scriptId,
      );
    }

    if (persisted.mode === 'script') {
      if (!persisted.scriptId) throw new ScriptUnavailableError();
      // P2-2 4.3：会话脚本与角色当前脚本相同时复用 currentScript；结果随 scope 返回，
      // buildPromptContext 不再第 3 次查询 scripts（常规会话路径 scripts 查询 = 1 次）。
      const script = persisted.scriptId === character.scriptId ? currentScript : await getScriptById(persisted.scriptId);
      if (!script || script.status !== 'active') throw new ScriptUnavailableError();
      return {
        mode: persisted.mode,
        scriptId: persisted.scriptId,
        script,
        ...resolveRoleplayState(persisted.mode, persisted.scriptId, requestedProfileId, requestedStoryTimeId),
      };
    }
    const roleplayState = resolveRoleplayState(
      persisted.mode,
      null,
      undefined,
      undefined,
    );
    roleplayState.roleplaySelection = {
      profileId: persisted.roleplayProfileId,
      storyTimeId: persisted.roleplayStoryTimeId,
    };
    return { mode: persisted.mode, scriptId: persisted.scriptId, script: null, ...roleplayState };
  }

  if (input.mode === 'free') {
    return { mode: 'free', scriptId: null, script: null, ...resolveRoleplayState('free', null, input.roleplayProfileId, input.roleplayStoryTimeId) };
  }

  if (input.mode === 'script') {
    if (!input.scriptId || input.scriptId !== character.scriptId || !currentScript) {
      throw new ScriptUnavailableError();
    }
    return {
      mode: 'script',
      scriptId: input.scriptId,
      script: currentScript,
      ...resolveRoleplayState('script', input.scriptId, input.roleplayProfileId, input.roleplayStoryTimeId),
    };
  }

  if (!currentScript || !character.scriptId) {
    throw new ScriptUnavailableError();
  }
  return {
    mode: 'script',
    scriptId: character.scriptId,
    script: currentScript,
    ...resolveRoleplayState('script', character.scriptId, input.roleplayProfileId, input.roleplayStoryTimeId),
  };
}

async function createPreparedGenerationResponse(input: {
  requestStartedAt: number;
  userId: string;
  characterId: string;
  sessionId: string;
  userMessageId: string;
  userMessage: string;
  modelTier: 'casual' | 'standard' | 'immersive';
  modelName: string;
  pointsPerCall: number;
  systemPrompt: string;
  scriptTitle?: string;
  worldSetting?: string;
  characterName: string;
  characterIdentity: string;
  agentId: string | null;
  cleanHistory: Array<{ role: 'user' | 'assistant'; content: string }>;
  clientMessageId?: string;
  generationAttempt: number;
  mode: ChatMode;
  scriptId: string | null;
  roleplayScope?: string | null;
  roleplayBoundary?: RoleplayBoundaryContext | null;
  generationSnapshot?: {
    modelTier: 'casual' | 'standard' | 'immersive';
    modelName: string;
    pointsPerCall: number;
    systemPrompt: string;
    scriptTitle?: string;
    worldSetting?: string;
    characterName: string;
    characterIdentity: string;
    agentId: string | null;
    mode: ChatMode;
    scriptId: string | null;
    roleplayScope?: string | null;
    roleplayBoundary?: RoleplayBoundaryContext | null;
  };
}): Promise<Response> {
  const snapshot = input.generationSnapshot;
  const modelTier = snapshot?.modelTier ?? input.modelTier;
  const modelName = snapshot?.modelName ?? input.modelName;
  const pointsPerCall = snapshot?.pointsPerCall ?? input.pointsPerCall;
  const systemPrompt = snapshot?.systemPrompt ?? input.systemPrompt;
  const scriptTitle = snapshot ? snapshot.scriptTitle : input.scriptTitle;
  const worldSetting = snapshot ? snapshot.worldSetting : input.worldSetting;
  const characterName = snapshot ? snapshot.characterName : input.characterName;
  const characterIdentity = snapshot ? snapshot.characterIdentity : input.characterIdentity;
  const agentId = snapshot ? snapshot.agentId : input.agentId;
  const mode = snapshot ? snapshot.mode : input.mode;
  const scriptId = snapshot ? snapshot.scriptId : input.scriptId;
  const roleplayScope = snapshot?.roleplayScope ?? input.roleplayScope;
  const roleplayBoundary = snapshot?.roleplayBoundary ?? input.roleplayBoundary;

  if (typeof ensureGenerationAttempt === 'function') {
    await ensureGenerationAttempt(input.userMessageId, input.generationAttempt, pointsPerCall);
  }
  // wallet 已在入口并行创建（4.2）；getBalance 内部幂等，保持原位。
  const balance = await getBalance(input.userId);
  if (balance < pointsPerCall) {
    await failTurn(input.userMessageId);
    if (typeof markGenerationAttemptCharge === 'function') {
      await markGenerationAttemptCharge(input.userMessageId, input.generationAttempt, 'failed', null, 'insufficient_points');
    }
    return errorResponse('insufficient_points', 402);
  }

  let consumeResult: Awaited<ReturnType<typeof consumePoints>>;
  try {
    consumeResult = await consumePoints(input.userId, pointsPerCall, `consume_${input.userMessageId}_${input.generationAttempt}`);
  } catch (error) {
    if (typeof markGenerationAttemptCharge === 'function') {
      const errorMessage = error instanceof Error ? error.message : String(error);
      await markGenerationAttemptCharge(input.userMessageId, input.generationAttempt, errorMessage === 'Insufficient balance' ? 'failed' : 'unknown', null, errorMessage).catch(() => undefined);
    }
    throw error;
  }
  if (typeof markGenerationAttemptCharge === 'function') {
    await markGenerationAttemptCharge(input.userMessageId, input.generationAttempt, 'succeeded', consumeResult.transactionId);
  }
  const messages = [
    { role: 'system' as const, content: systemPrompt },
    ...input.cleanHistory,
    { role: 'user' as const, content: input.userMessage },
  ];

  return createGenerationResponse({
    requestStartedAt: input.requestStartedAt,
    prepareMs: Date.now() - input.requestStartedAt,
    userId: input.userId,
    characterId: input.characterId,
    sessionId: input.sessionId,
    userMessageId: input.userMessageId,
    userMessage: input.userMessage,
    modelTier,
    modelName,
    pointsPerCall,
    walletTransactionId: consumeResult.transactionId,
    initialBalanceAfter: consumeResult.balanceAfter,
    systemPrompt,
    scriptTitle,
    worldSetting,
    characterName,
    characterIdentity,
    agentId,
    messages,
    clientMessageId: input.clientMessageId,
    generationAttempt: input.generationAttempt,
    mode,
    scriptId,
    roleplayScope: input.roleplayScope,
    roleplayBoundary: roleplayBoundary ?? null,
  });
}

async function buildPromptContext(
  userId: string,
  characterId: string,
  character: NonNullable<Awaited<ReturnType<typeof getCharacterWithPrompts>>>,
  scope: Pick<ResolvedRequestScope, 'mode' | 'scriptId' | 'roleplayContext' | 'roleplayBoundary'>,
  cleanHistory: Array<{ role: 'user' | 'assistant'; content: string }>,
  script: Script | null,
): Promise<{ systemPrompt: string; scriptTitle?: string; worldSetting?: string }> {
  // P2-2 4.3：script 由 resolveRequestScope 已加载并随 scope 传入，不再重复查询 scripts。
  // 角色 Agent 架构：记忆唯一事实源在 FastClaw，API 不再取 memories（开关内置空）；
  // 回查摘要随 clean history 一起退役（开关内 clean history 为 []，extractUserRecap 不再调用）。
  const [existingMemories, existingRelationship, user] = await Promise.all([
    config.useRoleplayAgents
      ? Promise.resolve(null)
      : getEnabledMemories(userId, characterId, scope.mode, scope.scriptId),
    getRelationship(userId, characterId),
    db
      .select({ preferredName: users.preferredName })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1)
      .then(([row]) => row ?? null),
  ]);

  return {
    systemPrompt: buildSystemPrompt(character, script, {
      mode: scope.mode,
      preferredName: user?.preferredName ?? undefined,
      roleplayContext: scope.roleplayContext ?? undefined,
      ...(config.useRoleplayAgents
        ? {}
        : {
            memories: (existingMemories ?? []).map((m) => ({ type: m.type, content: m.content })),
            userRecap: extractUserRecap(cleanHistory),
          }),
      bondLevel: existingRelationship?.bondLevel,
      bondExp: existingRelationship?.bondExp,
    }),
    scriptTitle: script?.title,
    worldSetting: script?.worldSetting,
  };
}

async function createBlockedInputResponse(
  sessionId: string,
  assistantMessageId: string,
  clientMessageId?: string,
): Promise<Response> {
  const safeMsg = '您的消息触发了安全机制，暂时无法发送。如有疑问，请联系客服。';
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(JSON.stringify({ type: 'delta', content: safeMsg }) + '\n'));
      controller.enqueue(encoder.encode(JSON.stringify({
        type: 'done',
        messageId: assistantMessageId,
        sessionId,
        blocked: true,
        ...(clientMessageId ? { clientMessageId } : {}),
      }) + '\n'));
      controller.close();
    },
  });
  return new Response(stream, { headers: STREAM_HEADERS });
}

// Spec 4：预检命中后的角色化引导响应。复用 createBlockedInputResponse 的流式构造模式，
// 但 done 形态为 outOfScope:true（不用 blocked:true），携带角色化文案全文。
function createProtocolProbeResponse(
  sessionId: string,
  assistantMessageId: string,
  clientMessageId?: string,
): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(JSON.stringify({ type: 'delta', content: PROTOCOL_PROBE_FALLBACK }) + '\n'));
      controller.enqueue(encoder.encode(JSON.stringify({
        type: 'done',
        messageId: assistantMessageId,
        sessionId,
        mood: 'neutral',
        outOfScope: true,
        ...(clientMessageId ? { clientMessageId } : {}),
      }) + '\n'));
      controller.close();
    },
  });
  return new Response(stream, { headers: STREAM_HEADERS });
}

function createReplayResponse(
  sessionId: string,
  assistantMessage: { id: string; content: string; mood: string | null },
  clientMessageId: string,
  relationship: { bondLevel: number; bondExp: number } | null,
  mode: ChatMode,
): Response {
  console.info({
    event: 'chat_stream_replayed',
    sessionId,
    assistantMessageId: assistantMessage.id,
    clientMessageId,
  });
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(JSON.stringify({ type: 'delta', content: assistantMessage.content }) + '\n'));
      controller.enqueue(encoder.encode(JSON.stringify({
        type: 'done',
        messageId: assistantMessage.id,
        sessionId,
        mode,
        ...(assistantMessage.mood ? { mood: assistantMessage.mood } : {}),
        clientMessageId,
        replayed: true,
        bondDelta: 0,
        leveledUp: false,
        ...(relationship ? {
          bondLevel: relationship.bondLevel,
          bondExp: relationship.bondExp,
        } : {}),
      }) + '\n'));
      controller.close();
    },
  });
  return new Response(stream, { headers: STREAM_HEADERS });
}

function createStreamErrorResponse(code: ChatStreamErrorCode, message?: string): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(JSON.stringify({ type: 'error', code, ...(message ? { message } : {}) }) + '\n'));
      controller.close();
    },
  });
  return new Response(stream, { headers: STREAM_HEADERS });
}

function safeEnqueue(
  controller: ReadableStreamDefaultController<Uint8Array>,
  value: Uint8Array,
): boolean {
  try {
    controller.enqueue(value);
    return true;
  } catch {
    return false;
  }
}

function safeClose(controller: ReadableStreamDefaultController<Uint8Array>): void {
  try {
    controller.close();
  } catch {
    // The client may already have cancelled the downstream stream.
  }
}

type ChatStreamErrorCode =
  | 'timeout'
  | 'upstream_error'
  | 'upstream_incomplete'
  | 'insufficient_points'
  | 'out_of_scope'
  | 'in_progress'
  | 'unknown';

async function refundGenerationAttempt(input: {
  userId: string;
  pointsPerCall: number;
  userMessageId: string;
  generationAttempt: number;
}): Promise<Awaited<ReturnType<typeof refundConsumedPoints>> | undefined> {
  if (typeof markGenerationAttemptRefund === 'function') {
    await Promise.resolve(markGenerationAttemptRefund(
      input.userMessageId,
      input.generationAttempt,
      'pending',
    )).catch(() => undefined);
  }
  try {
    const result = await refundConsumedPoints(
      input.userId,
      input.pointsPerCall,
      `refund_${input.userMessageId}_${input.generationAttempt}`,
    );
    if (typeof markGenerationAttemptRefund === 'function') {
      await Promise.resolve(markGenerationAttemptRefund(
        input.userMessageId,
        input.generationAttempt,
        'succeeded',
        result.transactionId,
      )).catch(() => undefined);
    }
    return result;
  } catch (error) {
    if (typeof markGenerationAttemptRefund === 'function') {
      await Promise.resolve(markGenerationAttemptRefund(
        input.userMessageId,
        input.generationAttempt,
        'unknown',
        null,
        error instanceof Error ? error.message : String(error),
      )).catch(() => undefined);
    }
    return undefined;
  }
}

function createGenerationResponse(input: {
  requestStartedAt: number;
  prepareMs: number;
  userId: string;
  characterId: string;
  sessionId: string;
  userMessageId: string;
  userMessage: string;
  modelTier: 'casual' | 'standard' | 'immersive';
  modelName: string;
  pointsPerCall: number;
  walletTransactionId: string;
  initialBalanceAfter: number;
  systemPrompt: string;
  scriptTitle?: string;
  worldSetting?: string;
  characterName: string;
  characterIdentity: string;
  agentId: string | null;
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
  clientMessageId?: string;
  generationAttempt: number;
  mode: ChatMode;
  scriptId: string | null;
  roleplayScope?: string | null;
  roleplayBoundary?: RoleplayBoundaryContext | null;
}): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      let fullContent = '';
      let sentContent = '';
      let turnCommitted = false;
      const streamingCleaner = createStreamingOutputCleaner();
      let usedFallback = !isFastClawConfigured();
      let actualModel: string | null = null;
      let balanceAfter = input.initialBalanceAfter;
      let generationMs = 0;
      let moderationMs = 0;
      let saveMs = 0;
      let effectsScheduledMs = 0;

      try {
        safeEnqueue(controller, encoder.encode(JSON.stringify({ type: 'status', mode: 'incremental_buffered', stage: 'generating' }) + '\n'));

        // 分类与主生成并行：生成前用「用户消息 + 角色 + 剧本」发起（无草稿），生成结束后只等宽限期。
        const scopeClassificationPromise = input.mode === 'script'
          ? classifyChatScopeNonBlocking({
              userMessage: input.userMessage,
              characterName: input.characterName,
              characterIdentity: input.characterIdentity,
              scriptTitle: input.scriptTitle,
              worldSetting: input.worldSetting,
            })
          : null;

        const generationStartedAt = Date.now();
        for await (const event of streamChat(input.systemPrompt, input.userMessage, {
          messages: input.messages,
          // 角色 Agent 请求头契约（Spec §8）：agentId/userId/sessionKey/scope/messageId。
          // clean history 在开关内为 []，messages 恒为 [system(动态上下文), user(当前消息)]。
          ...(config.useRoleplayAgents ? {
            agentId: input.agentId ?? undefined,
            userId: input.userId,
            sessionId: input.sessionId,
            scope: input.roleplayScope ?? (input.mode === 'script' && input.scriptId ? `script:${input.scriptId}:profile:free_user` : 'free'),
            ...(input.clientMessageId ? { messageId: input.clientMessageId } : {}),
          } : {}),
        })) {
          if (event.type === 'delta') {
            fullContent += event.content;
            const cleanedChunk = streamingCleaner.push(event.content);
            if (cleanedChunk) {
              sentContent += cleanedChunk;
              if (!input.roleplayBoundary) {
                safeEnqueue(controller, encoder.encode(JSON.stringify({ type: 'delta', content: cleanedChunk }) + '\n'));
              }
            }
          } else if (event.type === 'done') {
            usedFallback = event.fallback;
            actualModel = event.actualModel;
            break;
          } else if (event.type === 'error') {
            const code = event.code ?? 'unknown';
            const refundResult = await refundGenerationAttempt(input);
            if (refundResult) {
              balanceAfter = refundResult.balanceAfter;
            }
            await failTurn(input.userMessageId);
            await insertModelUsage(input, 'failed', 0, code, actualModel);
            generationMs = Date.now() - generationStartedAt;
            logChatLatency({
              sessionId: input.sessionId,
              userMessageId: input.userMessageId,
              prepareMs: input.prepareMs,
              generationMs,
              moderationMs,
              saveMs,
              effectsScheduledMs,
              totalUntilDoneMs: Date.now() - input.requestStartedAt,
              effectsAsync: false,
              blocked: false,
              error: event.message,
              errorCode: code,
            });
            safeEnqueue(controller, encoder.encode(JSON.stringify({ type: 'error', code }) + '\n'));
            safeClose(controller);
            return;
          }
        }
        generationMs = Date.now() - generationStartedAt;

        let boundaryFallback = false;
        if (input.roleplayBoundary) {
          const initial = sanitizeAssistantOutput(fullContent);
          if (!checkRoleplayOutput(initial.text, input.roleplayBoundary).valid) {
            let retryText = '';
            const repairSystemPrompt = `${input.systemPrompt}\n\n${roleplayBoundaryRepairPrompt(input.roleplayBoundary)}`;
            const repairMessages = input.messages.map((message, index) => index === 0 && message.role === 'system'
              ? { ...message, content: repairSystemPrompt }
              : message);
            try {
              for await (const event of streamChat(
                repairSystemPrompt,
                input.userMessage,
                {
                  messages: repairMessages,
                  agentId: input.agentId ?? undefined,
                  userId: input.userId,
                  sessionId: input.sessionId,
                  scope: input.roleplayScope ?? 'free',
                  ...(input.clientMessageId ? { messageId: input.clientMessageId } : {}),
                },
              )) {
                if (event.type === 'delta') retryText += event.content;
                if (event.type === 'done') {
                  usedFallback = event.fallback;
                  actualModel = event.actualModel;
                  break;
                }
              }
            } catch {
              retryText = '';
            }
            const retrySanitized = sanitizeAssistantOutput(retryText);
            if (retrySanitized.text && checkRoleplayOutput(retrySanitized.text, input.roleplayBoundary).valid) {
              fullContent = retryText;
              sentContent = retrySanitized.text;
            } else {
              boundaryFallback = true;
              sentContent = input.roleplayBoundary.mode === 'free'
                ? '我们之间的事，还是从此刻说起吧。你愿意先告诉我，今天最想聊什么吗？'
                : '这段往事我不想凭空替你认下。你愿意告诉我，你说的是哪一件事吗？';
            }
          } else {
            sentContent = initial.text;
          }
          safeEnqueue(controller, encoder.encode(JSON.stringify({ type: 'delta', content: sentContent }) + '\n'));
        }

        const moderationStartedAt = Date.now();
        const sanitizerResult = sanitizeAssistantOutput(fullContent, {
          characterId: input.characterId,
          modelName: actualModel ?? 'unknown',
          sessionId: input.sessionId,
          userMessageId: input.userMessageId,
        });
        const sanitizedText = sanitizerResult.text;
        const { mood, cleanedText } = parseMood(sanitizedText);

        let scopeClassification: ScopeClassification = 'in_scope';
        if (input.mode === 'script' && scopeClassificationPromise) {
          const outcome = await settleScopeWithinGrace(scopeClassificationPromise);
          if (outcome.settledInGrace) {
            scopeClassification = outcome.classification === 'out_of_scope' ? 'out_of_scope' : 'in_scope';
          } else {
            console.info({
              event: 'scope_classifier_grace_expired',
              sessionId: input.sessionId,
              userMessageId: input.userMessageId,
              clientMessageId: input.clientMessageId,
            });
          }
        }

        const isOutOfScope = scopeClassification === 'out_of_scope';
        // 关闭开关（现状）：越界用固定文案替换生成内容、退款、excludedFromContext。
        // 开关内（角色 Agent）：越界放行 agent 角色化处理——保留生成内容、退款（平台承担）、
        // 保留 outOfScope 状态标记与审计（Spec §6 计费行）；不加羁绊/成就（AC-P0-07）。
        if (isOutOfScope && !config.useRoleplayAgents) {
          const saveStartedAt = Date.now();
          const refundResult = await refundGenerationAttempt(input);
          if (!refundResult) {
            throw new Error('refund_pending');
          }
          balanceAfter = refundResult.balanceAfter;
          const saved = await finalizeAssistantTurn({
            sessionId: input.sessionId,
            userMessageId: input.userMessageId,
            content: OUT_OF_SCOPE_FALLBACK,
            mood: 'neutral',
            ...(input.clientMessageId ? { clientMessageId: input.clientMessageId } : {}),
            outOfScope: true,
            excludedFromContext: true,
            usage: {
              userId: input.userId,
              characterId: input.characterId,
              modelTier: input.modelTier,
              modelName: actualModel ?? 'unknown',
              walletTransactionId: null,
              status: 'out_of_scope',
              pointsConsumed: 0,
            },
          });
          turnCommitted = true;
          saveMs = Date.now() - saveStartedAt;
          moderationMs = Date.now() - moderationStartedAt;

          console.info({
            event: 'chat_turn_out_of_scope',
            sessionId: input.sessionId,
            userMessageId: input.userMessageId,
            assistantMessageId: saved.id,
            clientMessageId: input.clientMessageId,
          });
          logChatLatency({
            sessionId: input.sessionId,
            userMessageId: input.userMessageId,
            assistantMessageId: saved.id,
            prepareMs: input.prepareMs,
            generationMs,
            moderationMs,
            saveMs,
            effectsScheduledMs,
            totalUntilDoneMs: Date.now() - input.requestStartedAt,
            effectsAsync: false,
            blocked: false,
          });
          safeEnqueue(controller, encoder.encode(JSON.stringify({ type: 'delta', content: OUT_OF_SCOPE_FALLBACK }) + '\n'));
          safeEnqueue(controller, encoder.encode(JSON.stringify({
            type: 'done',
            messageId: saved.id,
            sessionId: input.sessionId,
            mode: input.mode,
            mood: 'neutral',
            outOfScope: true,
            // P1-1 集成修复：done.content == 落库 finalContent（OUT_OF_SCOPE_FALLBACK），
            // 客户端 onDone 以 content 覆盖气泡，消除「泄漏草稿 + 兜底文案」残留。
            content: OUT_OF_SCOPE_FALLBACK,
            ...(input.clientMessageId ? { clientMessageId: input.clientMessageId } : {}),
            balanceAfter,
          }) + '\n'));
          safeClose(controller);
          return;
        }

        const outputCheck = await checkOutput(sentContent, input.sessionId);
        const blocked = outputCheck.blocked;
        const finalContent = blocked ? '回复触发了安全机制，该消息已被替换。' : boundaryFallback ? sentContent : cleanedText;
        const finalMood = blocked ? null : (mood ?? 'neutral');
        moderationMs = Date.now() - moderationStartedAt;

        const saveStartedAt = Date.now();
        if (blocked || isOutOfScope || usedFallback || boundaryFallback) {
          const refundResult = await refundGenerationAttempt(input);
          if (!refundResult) {
            throw new Error('refund_pending');
          }
          balanceAfter = refundResult.balanceAfter;
        }
        const saved = await finalizeAssistantTurn({
          sessionId: input.sessionId,
          userMessageId: input.userMessageId,
          content: finalContent,
          mood: finalMood,
          ...(input.clientMessageId ? { clientMessageId: input.clientMessageId } : {}),
          ...(isOutOfScope ? { outOfScope: true } : {}),
          ...(blocked ? { excludedFromContext: true } : {}),
          usage: {
            userId: input.userId,
            characterId: input.characterId,
            modelTier: input.modelTier,
            modelName: usedFallback ? 'fallback' : (actualModel ?? 'unknown'),
            walletTransactionId: blocked || isOutOfScope || usedFallback || boundaryFallback ? null : input.walletTransactionId,
            status: usedFallback ? 'failed' : boundaryFallback ? 'filtered' : blocked ? 'filtered' : isOutOfScope ? 'out_of_scope' : 'success',
            pointsConsumed: blocked || isOutOfScope || usedFallback || boundaryFallback ? 0 : input.pointsPerCall,
            ...(sanitizerResult.jsonBlockStripped ? { errorCode: 'output_json_block' } : {}),
            ...(usedFallback ? { errorCode: 'fastclaw_fallback' } : {}),
          },
        });
        turnCommitted = true;
        saveMs = Date.now() - saveStartedAt;

        const effectsStartedAt = Date.now();
        const effectContext = {
          userId: input.userId,
          characterId: input.characterId,
          userMessage: input.userMessage,
          assistantMessage: finalContent,
          sessionId: input.sessionId,
          userMessageId: input.userMessageId,
          assistantMessageId: saved.id,
          mode: input.mode,
          scriptId: input.scriptId,
        };
        const effects = blocked || isOutOfScope || usedFallback || boundaryFallback
          ? { bond: null, unlockedAchievements: [], unlockedTitles: [] }
          : config.chatEffectsAsyncEnabled
            ? scheduleChatCompletionEffects(effectContext)
            : await runChatCompletionEffects(effectContext);
        const safeEffects = effects ?? { bond: null, unlockedAchievements: [], unlockedTitles: [] };
        effectsScheduledMs = Date.now() - effectsStartedAt;

        logChatLatency({
          sessionId: input.sessionId,
          userMessageId: input.userMessageId,
          assistantMessageId: saved.id,
          prepareMs: input.prepareMs,
          generationMs,
          moderationMs,
          saveMs,
          effectsScheduledMs,
          totalUntilDoneMs: Date.now() - input.requestStartedAt,
          effectsAsync: config.chatEffectsAsyncEnabled && !blocked && !isOutOfScope,
          blocked,
          ...(isOutOfScope ? { outOfScope: true } : {}),
        });

        if (isOutOfScope) {
          console.info({
            event: 'chat_turn_out_of_scope',
            sessionId: input.sessionId,
            userMessageId: input.userMessageId,
            assistantMessageId: saved.id,
            clientMessageId: input.clientMessageId,
            roleplay: true,
          });
        }

        if (blocked) {
          // 已展示内容在复核后命中过滤：追加修正提示，done.content 携带落库 finalContent 供客户端覆盖
          safeEnqueue(controller, encoder.encode(JSON.stringify({ type: 'delta', content: '（内容已按安全规则调整）' }) + '\n'));
        }
        safeEnqueue(controller, encoder.encode(JSON.stringify({
          type: 'done',
          messageId: saved.id,
          sessionId: input.sessionId,
          mode: input.mode,
          ...(finalMood ? { mood: finalMood } : {}),
          ...(usedFallback ? { fallback: true } : {}),
          ...(blocked ? { blocked: true, content: finalContent } : isOutOfScope ? { outOfScope: true, content: finalContent } : sanitizerResult.jsonBlockStripped ? { content: finalContent } : {}),
          ...(input.clientMessageId ? { clientMessageId: input.clientMessageId } : {}),
          ...(saved.bondLevel !== undefined ? { bondLevel: saved.bondLevel } : {}),
          ...(saved.bondExp !== undefined ? { bondExp: saved.bondExp } : {}),
          ...(saved.bondDelta !== undefined ? { bondDelta: saved.bondDelta } : {}),
          ...(saved.leveledUp !== undefined ? { leveledUp: saved.leveledUp } : {}),
          ...(!config.chatEffectsAsyncEnabled && safeEffects.unlockedAchievements.length > 0 ? { unlockedAchievements: safeEffects.unlockedAchievements } : {}),
          ...(!config.chatEffectsAsyncEnabled && safeEffects.unlockedTitles.length > 0 ? { unlockedTitles: safeEffects.unlockedTitles } : {}),
          balanceAfter,
        }) + '\n'));
        safeClose(controller);
      } catch (err) {
        if (turnCommitted) {
          logChatLatency({
            sessionId: input.sessionId,
            userMessageId: input.userMessageId,
            prepareMs: input.prepareMs,
            generationMs,
            moderationMs,
            saveMs,
            effectsScheduledMs,
            totalUntilDoneMs: Date.now() - input.requestStartedAt,
            effectsAsync: config.chatEffectsAsyncEnabled,
            blocked: false,
            error: err instanceof Error ? err.message : 'post-commit stream delivery failed',
            errorCode: 'post_commit_delivery_error',
          });
          safeClose(controller);
          return;
        }
        await refundGenerationAttempt(input);
        const errorMessage = err instanceof Error ? err.message : 'Stream error';
        await failTurn(input.userMessageId).catch(() => undefined);
        await insertModelUsage(input, 'failed', 0, 'unknown', actualModel).catch(() => undefined);
        logChatLatency({
          sessionId: input.sessionId,
          userMessageId: input.userMessageId,
          prepareMs: input.prepareMs,
          generationMs,
          moderationMs,
          saveMs,
          effectsScheduledMs,
          totalUntilDoneMs: Date.now() - input.requestStartedAt,
          effectsAsync: false,
          blocked: false,
          error: errorMessage,
          errorCode: 'unknown',
        });
        safeEnqueue(controller, encoder.encode(JSON.stringify({ type: 'error', code: 'unknown' }) + '\n'));
        safeClose(controller);
      }
    },
  });

  return new Response(stream, { headers: STREAM_HEADERS });
}

function scheduleChatCompletionEffects(
  input: Parameters<typeof runChatCompletionEffects>[0],
): Awaited<ReturnType<typeof runChatCompletionEffects>> {
  void runChatCompletionEffects(input).catch((err) => {
    console.error({
      event: 'chat_completion_effects_failed',
      sessionId: input.sessionId,
      userMessageId: input.userMessageId,
      assistantMessageId: input.assistantMessageId,
      error: err instanceof Error ? err.message : String(err),
    });
  });
  return { bond: null, unlockedAchievements: [], unlockedTitles: [] };
}

function logChatLatency(input: {
  sessionId: string;
  userMessageId: string;
  assistantMessageId?: string;
  prepareMs: number;
  generationMs: number;
  moderationMs: number;
  saveMs: number;
  effectsScheduledMs: number;
  totalUntilDoneMs: number;
  effectsAsync: boolean;
  blocked: boolean;
  error?: string;
  errorCode?: string;
}): void {
  console.info({
    event: 'chat_stream_latency',
    sessionId: input.sessionId,
    userMessageId: input.userMessageId,
    assistantMessageId: input.assistantMessageId,
    prepareMs: input.prepareMs,
    generationMs: input.generationMs,
    moderationMs: input.moderationMs,
    saveMs: input.saveMs,
    effectsScheduledMs: input.effectsScheduledMs,
    totalUntilDoneMs: input.totalUntilDoneMs,
    effectsAsync: input.effectsAsync,
    blocked: input.blocked,
    ...(input.error ? { error: input.error } : {}),
    ...(input.errorCode ? { errorCode: input.errorCode } : {}),
  });
}

async function insertModelUsage(
  input: {
    userId: string;
    characterId: string;
    sessionId: string;
    modelTier: 'casual' | 'standard' | 'immersive';
    modelName: string;
    walletTransactionId: string;
    clientMessageId?: string;
  },
  status: 'success' | 'failed' | 'filtered' | 'out_of_scope',
  pointsConsumed: number,
  errorCode?: string,
  actualModel?: string | null,
): Promise<void> {
  await db.insert(modelUsageLogs).values({
    userId: input.userId,
    characterId: input.characterId,
    sessionId: input.sessionId,
    modelTier: input.modelTier,
    modelName: actualModel ?? 'unknown',
    pointsConsumed,
    walletTransactionId: status === 'success' ? input.walletTransactionId : null,
    clientMessageId: input.clientMessageId ?? null,
    errorCode: errorCode ?? null,
    status,
  });
}
