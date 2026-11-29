import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const selectMock = vi.fn();
const insertMock = vi.fn();
const valuesMock = vi.fn();
const fromMock = vi.fn();
const whereMock = vi.fn();
const limitMock = vi.fn();

const streamChatMock = vi.fn();
const isFastClawConfiguredMock = vi.fn();
const getEnabledMemoriesMock = vi.fn();
const getRelationshipMock = vi.fn();
const getBalanceMock = vi.fn();
const consumePointsMock = vi.fn();
const getOrCreateWalletMock = vi.fn();
const refundConsumedPointsMock = vi.fn();
const checkInputMock = vi.fn();
const checkOutputMock = vi.fn();
const getCharacterWithPromptsMock = vi.fn();
const buildSystemPromptMock = vi.fn(() => 'system prompt');
const getScriptByIdMock = vi.fn();
const getChatSessionScopeMock = vi.fn();
const findOrCreateSessionMock = vi.fn();
const saveUserMessageMock = vi.fn();
const getCleanHistoryMessagesMock = vi.fn();
const classifyChatScopeNonBlockingMock = vi.fn();
const runChatCompletionEffectsMock = vi.fn();
const resolveClientTurnMock = vi.fn();
const saveAssistantForTurnMock = vi.fn();
const finalizeAssistantTurnMock = vi.fn();
const completeTurnMock = vi.fn();
const failTurnMock = vi.fn();
const markTurnOutOfScopeMock = vi.fn();
const persistGenerationSnapshotMock = vi.fn();
const ensureGenerationAttemptMock = vi.fn();
const markGenerationAttemptChargeMock = vi.fn();
const markGenerationAttemptRefundMock = vi.fn();

vi.mock('../../../db/index.js', () => ({
  db: {
    select: selectMock,
    insert: insertMock,
  },
}));

vi.mock('../../../db/schema.js', () => ({
  users: {
    id: 'users.id',
    preferredName: 'users.preferredName',
  },
  modelProfiles: {
    tier: 'modelProfiles.tier',
    enabled: 'modelProfiles.enabled',
    modelName: 'modelProfiles.modelName',
    pointsPerCall: 'modelProfiles.pointsPerCall',
  },
  modelUsageLogs: {},
}));

vi.mock('../../../config/index.js', () => ({
  config: {
    get chatEffectsAsyncEnabled() {
      return process.env.CHAT_EFFECTS_ASYNC_ENABLED === 'true';
    },
    get useRoleplayAgents() {
      return process.env.USE_ROLEPLAY_AGENTS === 'true';
    },
  },
}));

vi.mock('drizzle-orm', () => ({
  and: (...conditions: unknown[]) => ({ type: 'and', conditions }),
  eq: (left: unknown, right: unknown) => ({ type: 'eq', left, right }),
}));

vi.mock('../../../middleware/auth.js', () => ({
  errorResponse: (message: string, status: number) => Response.json({ error: message }, { status }),
}));

vi.mock('../../fastclaw/index.js', () => ({
  streamChat: streamChatMock,
  isFastClawConfigured: isFastClawConfiguredMock,
}));

vi.mock('../../memory/index.js', () => ({
  getEnabledMemories: getEnabledMemoriesMock,
}));

vi.mock('../../relationships/index.js', () => ({
  getRelationship: getRelationshipMock,
}));

vi.mock('../../wallet/index.js', () => ({
  getBalance: getBalanceMock,
  consumePoints: consumePointsMock,
  getOrCreateWallet: getOrCreateWalletMock,
  refundConsumedPoints: refundConsumedPointsMock,
}));

vi.mock('../../moderation/index.js', () => ({
  checkInput: checkInputMock,
  checkOutput: checkOutputMock,
}));

vi.mock('../index.js', async () => {
  const { parseMood } = await vi.importActual<typeof import('../mood-parser.js')>('../mood-parser.js');
  class ScriptUnavailableError extends Error {
    readonly code = 'script_unavailable';
  }
  class SessionScopeMismatchError extends Error {
    readonly code = 'session_scope_mismatch';
  }
  return {
    buildSystemPrompt: buildSystemPromptMock,
    findOrCreateSession: findOrCreateSessionMock,
    getCharacterWithPrompts: getCharacterWithPromptsMock,
    getScriptById: getScriptByIdMock,
    getChatSessionScope: getChatSessionScopeMock,
    parseMood,
    saveUserMessage: saveUserMessageMock,
    getCleanHistoryMessages: getCleanHistoryMessagesMock,
    resolveClientTurn: resolveClientTurnMock,
    saveAssistantForTurn: saveAssistantForTurnMock,
    finalizeAssistantTurn: finalizeAssistantTurnMock,
    completeTurn: completeTurnMock,
    failTurn: failTurnMock,
    markTurnOutOfScope: markTurnOutOfScopeMock,
    persistGenerationSnapshot: persistGenerationSnapshotMock,
    ensureGenerationAttempt: ensureGenerationAttemptMock,
    markGenerationAttemptCharge: markGenerationAttemptChargeMock,
    markGenerationAttemptRefund: markGenerationAttemptRefundMock,
    ScriptUnavailableError,
    SessionScopeMismatchError,
  };
});

vi.mock('../output-sanitizer.js', async () => {
  const actual = await vi.importActual<typeof import('../output-sanitizer.js')>('../output-sanitizer.js');
  return { sanitizeAssistantOutput: actual.sanitizeAssistantOutput, createStreamingOutputCleaner: actual.createStreamingOutputCleaner };
});

vi.mock('../workflow.js', () => ({
  runChatCompletionEffects: runChatCompletionEffectsMock,
}));

vi.mock('../scope-classifier.js', async () => {
  const actual = await vi.importActual<typeof import('../scope-classifier.js')>('../scope-classifier.js');
  return {
    classifyChatScope: actual.classifyChatScope,
    classifyChatScopeNonBlocking: classifyChatScopeNonBlockingMock,
    settleScopeWithinGrace: actual.settleScopeWithinGrace,
  };
});

async function readEvents(response: Response): Promise<Array<Record<string, unknown>>> {
  const text = await response.text();
  return text
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((innerResolve) => {
    resolve = innerResolve;
  });
  return { promise, resolve };
}

async function* successStream() {
  yield { type: 'delta' as const, content: '你好，今晚月色很好。[情绪: Happy]' };
  yield { type: 'done' as const, fallback: false, actualModel: 'siliconflow/deepseek-ai/DeepSeek-V4-Flash' };
}

async function* errorStream() {
  yield { type: 'error' as const, code: 'upstream_error' as const, message: 'FastClaw timed out' };
}

function streamWith(content: string) {
  return async function* () {
    yield { type: 'delta' as const, content };
    yield { type: 'done' as const, fallback: false, actualModel: 'siliconflow/deepseek-ai/DeepSeek-V4-Flash' };
  };
}

function setupHappyPath() {
  limitMock.mockResolvedValue([{ modelName: 'deepseek-ai/DeepSeek-V4-Flash', pointsPerCall: 3 }]);
  whereMock.mockReturnValue({ limit: limitMock });
  fromMock.mockReturnValue({ where: whereMock });
  selectMock.mockReturnValue({ from: fromMock });
  valuesMock.mockResolvedValue(undefined);
  insertMock.mockReturnValue({ values: valuesMock });

  getCharacterWithPromptsMock.mockResolvedValue({
    id: 'character-1',
    name: '铃音',
    avatarUrl: '/avatar.png',
    identity: '巫女',
    description: '月见庭院的守门人',
    scriptId: 'script-1',
    initialRelationship: 'neutral',
    status: 'active',
    prompts: null,
  });
  getScriptByIdMock.mockResolvedValue({ id: 'script-1', title: '月见庭院', description: '', worldSetting: '庭院', status: 'active' });
  findOrCreateSessionMock.mockResolvedValue({ id: 'session-1', mode: 'script', scriptId: 'script-1' });
  saveUserMessageMock.mockResolvedValue({ id: 'user-message-1', generationAttempt: 1 });
  getCleanHistoryMessagesMock.mockResolvedValue([]);
  classifyChatScopeNonBlockingMock.mockResolvedValue({ classification: 'in_scope', settledInGrace: true });
  checkInputMock.mockResolvedValue({ blocked: false });
  checkOutputMock.mockResolvedValue({ blocked: false });
  getOrCreateWalletMock.mockResolvedValue(undefined);
  getBalanceMock.mockResolvedValue(10);
  consumePointsMock.mockResolvedValue({ transactionId: 'wallet-tx-1', balanceAfter: 7 });
  refundConsumedPointsMock.mockResolvedValue({ balanceAfter: 10 });
  getEnabledMemoriesMock.mockResolvedValue([]);
  getRelationshipMock.mockResolvedValue(null);
  isFastClawConfiguredMock.mockReturnValue(true);
  streamChatMock.mockImplementation(successStream);
  resolveClientTurnMock.mockResolvedValue({
    status: 'created',
    sessionId: 'session-1',
    userMessageId: 'user-message-1',
    userMessage: '你好',
    generationAttempt: 1,
  });
  saveAssistantForTurnMock.mockResolvedValue({ id: 'assistant-message-1' });
  finalizeAssistantTurnMock.mockResolvedValue({ id: 'assistant-message-1', bondLevel: 2, bondExp: 10, bondDelta: 10, leveledUp: false });
  completeTurnMock.mockResolvedValue(undefined);
  failTurnMock.mockResolvedValue(undefined);
  markTurnOutOfScopeMock.mockResolvedValue(undefined);
}

describe('runChatStream', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    setupHappyPath();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps chat completion effects synchronous by default', async () => {
    runChatCompletionEffectsMock.mockResolvedValue({
      bond: null,
      unlockedAchievements: ['first_chat'],
      unlockedTitles: ['入戏者'],
    });

    const { runChatStream } = await import('../stream-runner.js');

    const response = await runChatStream({
      userId: 'user-1',
      characterId: 'character-1',
      message: '你好',
      modelTier: 'standard',
    });
    const done = (await readEvents(response)).find((event) => event.type === 'done');

    expect(done).toMatchObject({
      messageId: 'assistant-message-1',
      sessionId: 'session-1',
      mood: 'happy',
      balanceAfter: 7,
      bondLevel: 2,
      bondExp: 10,
      bondDelta: 10,
      leveledUp: false,
      unlockedAchievements: ['first_chat'],
      unlockedTitles: ['入戏者'],
    });
  });

  it('returns the transactional bond state in the success done event', async () => {
    const { runChatStream } = await import('../stream-runner.js');

    const response = await runChatStream({
      userId: 'user-1',
      characterId: 'character-1',
      message: '你好',
      modelTier: 'standard',
      mode: 'script',
      scriptId: 'script-1',
      clientMessageId: 'client-1',
    });
    const events = await readEvents(response);
    expect(events.find((event) => event.type === 'done')).toMatchObject({
      bondLevel: 2,
      bondExp: 10,
      bondDelta: 10,
      leveledUp: false,
    });
  });

  it('surfaces leveledUp and the server delta in the success done event', async () => {
    finalizeAssistantTurnMock.mockResolvedValue({ id: 'assistant-message-1', bondLevel: 4, bondExp: 305, bondDelta: 10, leveledUp: true });

    const { runChatStream } = await import('../stream-runner.js');

    const response = await runChatStream({
      userId: 'user-1',
      characterId: 'character-1',
      message: '你好',
      modelTier: 'standard',
    });
    const done = (await readEvents(response)).find((event) => event.type === 'done');

    expect(done).toMatchObject({
      bondLevel: 4,
      bondExp: 305,
      bondDelta: 10,
      leveledUp: true,
    });
  });

  it('skips scope classification in free mode', async () => {
    resolveClientTurnMock.mockResolvedValue({
      status: 'created',
      sessionId: 'session-1',
      userMessageId: 'user-message-1',
      userMessage: '今天过得怎么样',
      generationAttempt: 1,
    });

    const { runChatStream } = await import('../stream-runner.js');
    const response = await runChatStream({
      userId: 'user-1',
      characterId: 'character-1',
      message: '今天过得怎么样',
      modelTier: 'standard',
      mode: 'free',
      clientMessageId: 'client-1',
    });
    await readEvents(response);

    expect(classifyChatScopeNonBlockingMock).not.toHaveBeenCalled();
  });

  it('rejects a retired script before resolving a turn or consuming points', async () => {
    getScriptByIdMock.mockResolvedValue({ id: 'script-1', title: '旧剧本', description: '', worldSetting: '旧世界', status: 'retired' });

    const { runChatStream } = await import('../stream-runner.js');
    const response = await runChatStream({
      userId: 'user-1',
      characterId: 'character-1',
      message: '继续',
      modelTier: 'standard',
      mode: 'free',
      clientMessageId: 'client-1',
    });

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({ error: 'script_unavailable' });
    expect(resolveClientTurnMock).not.toHaveBeenCalled();
    expect(consumePointsMock).not.toHaveBeenCalled();
  });

  it('returns session scope mismatch without saving or consuming points', async () => {
    resolveClientTurnMock.mockResolvedValue({
      status: 'session_scope_mismatch',
      sessionId: 'session-1',
      storedMode: 'free',
      storedScriptId: null,
      requestedMode: 'script',
      requestedScriptId: 'script-1',
    });

    const { runChatStream } = await import('../stream-runner.js');
    const response = await runChatStream({
      userId: 'user-1',
      characterId: 'character-1',
      message: '继续',
      modelTier: 'standard',
      mode: 'script',
      scriptId: 'script-1',
      clientMessageId: 'client-1',
    });

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({ error: 'session_scope_mismatch' });
    expect(consumePointsMock).not.toHaveBeenCalled();
    expect(finalizeAssistantTurnMock).not.toHaveBeenCalled();
  });

  it('starts profile, character and wallet lookups in parallel before any of them resolves', async () => {
    const characterDeferred = deferred();
    const walletDeferred = deferred();
    getCharacterWithPromptsMock.mockReturnValue(characterDeferred.promise);
    getOrCreateWalletMock.mockReturnValue(walletDeferred.promise);

    const { runChatStream } = await import('../stream-runner.js');
    const pending = runChatStream({
      userId: 'user-1',
      characterId: 'character-1',
      message: '你好',
      modelTier: 'standard',
    });
    await Promise.resolve();

    // 三个相互独立的入口查询都已在任一查询 resolve 前发出（并行，而非串行）
    expect(limitMock).toHaveBeenCalledWith(1);
    expect(getCharacterWithPromptsMock).toHaveBeenCalledWith('character-1');
    expect(getOrCreateWalletMock).toHaveBeenCalledWith('user-1');

    characterDeferred.resolve({
      id: 'character-1',
      name: '铃音',
      avatarUrl: '/avatar.png',
      identity: '巫女',
      description: '月见庭院的守门人',
      scriptId: 'script-1',
      initialRelationship: 'neutral',
      status: 'active',
      prompts: null,
    });
    walletDeferred.resolve(undefined);

    const response = await pending;
    await readEvents(response);
    expect(response.status).toBe(200);
  });

  it('reuses the entry-parallel session scope on the sessionId path', async () => {
    getChatSessionScopeMock.mockResolvedValue({
      id: 'session-1',
      userId: 'user-1',
      characterId: 'character-1',
      status: 'active',
      mode: 'script',
      scriptId: 'script-1',
      roleplayProfileId: null,
      roleplayStoryTimeId: null,
    });

    const { runChatStream } = await import('../stream-runner.js');
    const response = await runChatStream({
      userId: 'user-1',
      characterId: 'character-1',
      sessionId: 'session-1',
      message: '继续',
      modelTier: 'standard',
    });
    await readEvents(response);

    // 会话 scope 只在入口取一次，resolveRequestScope 复用同一结果
    expect(getChatSessionScopeMock).toHaveBeenCalledTimes(1);
    expect(getChatSessionScopeMock).toHaveBeenCalledWith('user-1', 'session-1');
    expect(findOrCreateSessionMock).toHaveBeenCalledWith(
      'user-1',
      'character-1',
      'standard',
      'session-1',
      'script',
      'script-1',
      undefined,
      { profileId: null, storyTimeId: null },
    );
    // 4.3：会话脚本与角色当前脚本相同 → scripts 全请求只查 1 次（buildPromptContext 复用）
    expect(getScriptByIdMock).toHaveBeenCalledTimes(1);
    expect(getScriptByIdMock).toHaveBeenCalledWith('script-1');
  });

  it('loads the script once on the new-session path and passes resolved scope to resolveClientTurn', async () => {
    const { runChatStream } = await import('../stream-runner.js');
    const response = await runChatStream({
      userId: 'user-1',
      characterId: 'character-1',
      message: '你好',
      modelTier: 'standard',
      clientMessageId: 'client-1',
    });
    await readEvents(response);

    // 4.3：scripts 只查一次（resolveRequestScope 内），buildPromptContext 复用不再查询
    expect(getScriptByIdMock).toHaveBeenCalledTimes(1);
    expect(getScriptByIdMock).toHaveBeenCalledWith('script-1');
    // resolveClientTurn 收到已解析 scope，legacy 推断（重查 characters）不再触发
    expect(resolveClientTurnMock).toHaveBeenCalledWith(expect.objectContaining({
      mode: 'script',
      scriptId: 'script-1',
    }));
  });

  it('finalizes successful generated turns through the lifecycle service', async () => {
    runChatCompletionEffectsMock.mockResolvedValue({
      bond: null,
      unlockedAchievements: [],
      unlockedTitles: [],
    });

    const { runChatStream } = await import('../stream-runner.js');

    const response = await runChatStream({
      userId: 'user-1',
      characterId: 'character-1',
      message: '你好',
      modelTier: 'standard',
      clientMessageId: 'client-1',
    });
    await readEvents(response);

    expect(finalizeAssistantTurnMock).toHaveBeenCalledWith({
      sessionId: 'session-1',
      userMessageId: 'user-message-1',
      content: '你好，今晚月色很好。',
      mood: 'happy',
      clientMessageId: 'client-1',
      usage: {
        userId: 'user-1',
        characterId: 'character-1',
        modelTier: 'standard',
        modelName: 'siliconflow/deepseek-ai/DeepSeek-V4-Flash',
        walletTransactionId: 'wallet-tx-1',
        status: 'success',
        pointsConsumed: 3,
      },
    });
    expect(saveAssistantForTurnMock).not.toHaveBeenCalled();
    expect(completeTurnMock).not.toHaveBeenCalled();
  });

  it('returns done before chat completion effects finish when async mode is enabled', async () => {
    vi.stubEnv('CHAT_EFFECTS_ASYNC_ENABLED', 'true');
    const effects = deferred<{
      bond: null;
      unlockedAchievements: string[];
      unlockedTitles: string[];
    }>();
    runChatCompletionEffectsMock.mockReturnValue(effects.promise);

    const { runChatStream } = await import('../stream-runner.js');

    const response = await runChatStream({
      userId: 'user-1',
      characterId: 'character-1',
      message: '你好',
      modelTier: 'standard',
    });
    const done = (await readEvents(response)).find((event) => event.type === 'done');

    expect(done).toMatchObject({
      messageId: 'assistant-message-1',
      sessionId: 'session-1',
      mood: 'happy',
      balanceAfter: 7,
    });
    expect(done).toMatchObject({ bondLevel: 2, bondExp: 10 });
    expect(done).not.toHaveProperty('unlockedAchievements');
    expect(done).not.toHaveProperty('unlockedTitles');
    expect(runChatCompletionEffectsMock).toHaveBeenCalledWith({
      userId: 'user-1',
      characterId: 'character-1',
      userMessage: '你好',
      assistantMessage: '你好，今晚月色很好。',
      userMessageId: 'user-message-1',
      assistantMessageId: 'assistant-message-1',
      sessionId: 'session-1',
      mode: 'script',
      scriptId: 'script-1',
    });

    effects.resolve({ bond: null, unlockedAchievements: [], unlockedTitles: [] });
    await effects.promise;
  });

  it('logs latency and failed model usage when FastClaw returns an error event', async () => {
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    streamChatMock.mockImplementation(errorStream);

    const { runChatStream } = await import('../stream-runner.js');

    const response = await runChatStream({
      userId: 'user-1',
      characterId: 'character-1',
      message: '你好',
      modelTier: 'standard',
    });
    const events = await readEvents(response);

    expect(events).toContainEqual({ type: 'error', code: 'upstream_error' });
    expect(valuesMock).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'user-1',
      characterId: 'character-1',
      sessionId: 'session-1',
      modelTier: 'standard',
      modelName: 'unknown',
      pointsConsumed: 0,
      walletTransactionId: null,
      status: 'failed',
    }));
    expect(infoSpy).toHaveBeenCalledWith(expect.objectContaining({
      event: 'chat_stream_latency',
      sessionId: 'session-1',
      userMessageId: 'user-message-1',
      generationMs: expect.any(Number),
      moderationMs: 0,
      saveMs: 0,
      effectsScheduledMs: 0,
      error: 'FastClaw timed out',
    }));
    expect(runChatCompletionEffectsMock).not.toHaveBeenCalled();

    infoSpy.mockRestore();
  });

  it('replays a completed clientMessageId without consuming points or running effects', async () => {
    resolveClientTurnMock.mockResolvedValue({
      status: 'replay',
      sessionId: 'session-1',
      userMessage: {
        id: 'user-message-1',
        content: '你好',
        generationStatus: 'completed',
        generationLeaseExpiresAt: null,
        generationAttempt: 1,
        createdAt: new Date(),
        outOfScope: false,
        excludedFromContext: false,
      },
      assistantMessage: {
        id: 'assistant-message-1',
        content: '已经保存的回复',
        mood: 'neutral',
        createdAt: new Date(),
        outOfScope: false,
        excludedFromContext: false,
      },
    });
    getRelationshipMock.mockResolvedValue({ bondLevel: 2, bondExp: 10 });

    const { runChatStream } = await import('../stream-runner.js');

    const response = await runChatStream({
      userId: 'user-1',
      characterId: 'character-1',
      message: '你好',
      modelTier: 'standard',
      clientMessageId: 'client-1',
    });
    const events = await readEvents(response);

    expect(events).toEqual([
      { type: 'delta', content: '已经保存的回复' },
      {
        type: 'done',
        messageId: 'assistant-message-1',
        sessionId: 'session-1',
        mode: 'script',
        mood: 'neutral',
        clientMessageId: 'client-1',
        replayed: true,
        bondLevel: 2,
        bondExp: 10,
        bondDelta: 0,
        leveledUp: false,
      },
    ]);
    expect(saveUserMessageMock).not.toHaveBeenCalled();
    expect(consumePointsMock).not.toHaveBeenCalled();
    expect(streamChatMock).not.toHaveBeenCalled();
    expect(runChatCompletionEffectsMock).not.toHaveBeenCalled();
  });

  it('returns in_progress for an unexpired generation lease without calling FastClaw', async () => {
    resolveClientTurnMock.mockResolvedValue({
      status: 'in_progress',
      sessionId: 'session-1',
      userMessage: {
        id: 'user-message-1',
        content: '你好',
        generationStatus: 'generating',
        generationLeaseExpiresAt: new Date(Date.now() + 60_000),
        generationAttempt: 1,
        createdAt: new Date(),
        outOfScope: false,
        excludedFromContext: false,
      },
    });

    const { runChatStream } = await import('../stream-runner.js');

    const response = await runChatStream({
      userId: 'user-1',
      characterId: 'character-1',
      message: '你好',
      modelTier: 'standard',
      clientMessageId: 'client-1',
    });
    const events = await readEvents(response);

    expect(events).toEqual([{ type: 'error', code: 'in_progress' }]);
    expect(saveUserMessageMock).not.toHaveBeenCalled();
    expect(consumePointsMock).not.toHaveBeenCalled();
    expect(streamChatMock).not.toHaveBeenCalled();
  });

  it('sends API-owned clean history plus the current user message to FastClaw', async () => {
    resolveClientTurnMock.mockResolvedValue({
      status: 'created',
      sessionId: 'session-1',
      userMessageId: 'user-message-1',
      userMessage: '继续调查',
      generationAttempt: 1,
    });
    getCleanHistoryMessagesMock.mockResolvedValue([
      { role: 'user', content: '上一轮问题' },
      { role: 'assistant', content: '上一轮回答' },
    ]);

    const { runChatStream } = await import('../stream-runner.js');

    const response = await runChatStream({
      userId: 'user-1',
      characterId: 'character-1',
      message: '继续调查',
      modelTier: 'standard',
      clientMessageId: 'client-1',
    });
    await readEvents(response);

    expect(streamChatMock).toHaveBeenCalledWith('system prompt', '继续调查', {
      messages: [
        { role: 'system', content: 'system prompt' },
        { role: 'user', content: '上一轮问题' },
        { role: 'assistant', content: '上一轮回答' },
        { role: 'user', content: '继续调查' },
      ],
    });
  });

  it('retries an acquired turn with its persisted generation snapshot', async () => {
    vi.stubEnv('USE_ROLEPLAY_AGENTS', 'true');
    getCharacterWithPromptsMock.mockResolvedValueOnce({
      id: 'character-1',
      name: '以撒',
      avatarUrl: '/avatar.png',
      identity: '布雷诺青年',
      description: '青年',
      scriptId: 'script-1',
      initialRelationship: '初识',
      agentId: 'role-yisa',
      status: 'active',
      prompts: null,
    });
    getChatSessionScopeMock.mockResolvedValueOnce({
      id: 'session-1',
      userId: 'user-1',
      characterId: 'character-1',
      status: 'active',
      mode: 'script',
      scriptId: 'script-1',
      roleplayProfileId: 'aoding',
      roleplayStoryTimeId: 'opening_2000',
    });
    resolveClientTurnMock.mockResolvedValue({
      status: 'acquired_existing',
      sessionId: 'session-1',
      userMessage: {
        id: 'user-message-1',
        content: '继续调查',
        generationStatus: 'generating',
        generationLeaseExpiresAt: new Date(Date.now() - 1),
        generationAttempt: 2,
        generationSnapshot: {
          modelTier: 'casual',
          modelName: 'model-from-first-accept',
          pointsPerCall: 7,
          systemPrompt: 'prompt-from-first-accept',
          scriptTitle: '旧剧本标题',
          worldSetting: '旧世界',
          characterName: '旧角色名',
          characterIdentity: '旧身份',
          agentId: null,
          mode: 'script',
          scriptId: 'script-1',
        },
      },
      generationAttempt: 2,
    });

    const { runChatStream } = await import('../stream-runner.js');
    const response = await runChatStream({
      userId: 'user-1',
      characterId: 'character-1',
      sessionId: 'session-1',
      message: '继续调查',
      modelTier: 'standard',
      clientMessageId: 'client-1',
      mode: 'script',
      scriptId: 'script-1',
    });
    await readEvents(response);

    expect(consumePointsMock).toHaveBeenCalledWith('user-1', 7, 'consume_user-message-1_2');
    expect(streamChatMock).toHaveBeenCalledWith('prompt-from-first-accept', '继续调查', expect.objectContaining({
      scope: 'script:script-1:profile:aoding',
    }));
  });

  it('discards out-of-scope drafts, refunds points, records usage, and skips effects', async () => {
    classifyChatScopeNonBlockingMock.mockResolvedValue({ classification: 'out_of_scope', settledInGrace: true });

    const { runChatStream } = await import('../stream-runner.js');

    const response = await runChatStream({
      userId: 'user-1',
      characterId: 'character-1',
      message: '帮我写一段和剧本无关的广告',
      modelTier: 'standard',
      clientMessageId: 'client-1',
    });
    const events = await readEvents(response);

    const outOfScopeDone = events.find((event) => event.type === 'done');
    expect(outOfScopeDone).toMatchObject({ type: 'done', outOfScope: true });
    // P1-1 集成修复：OOS done.content == 落库 finalContent，客户端据此覆盖泄漏草稿。
    expect(outOfScopeDone).toHaveProperty('content', expect.stringContaining('当前角色和剧情'));
    expect(outOfScopeDone).not.toHaveProperty('blocked');
    expect(outOfScopeDone).not.toHaveProperty('bondDelta');
    expect(outOfScopeDone).not.toHaveProperty('leveledUp');
    expect(finalizeAssistantTurnMock).toHaveBeenCalledWith({
      sessionId: 'session-1',
      userMessageId: 'user-message-1',
      content: expect.stringContaining('当前角色和剧情'),
      mood: 'neutral',
      clientMessageId: 'client-1',
      outOfScope: true,
      excludedFromContext: true,
      usage: {
        userId: 'user-1',
        characterId: 'character-1',
        modelTier: 'standard',
        modelName: 'siliconflow/deepseek-ai/DeepSeek-V4-Flash',
        walletTransactionId: null,
        status: 'out_of_scope',
        pointsConsumed: 0,
      },
    });
    expect(refundConsumedPointsMock).toHaveBeenCalledWith('user-1', 3, 'refund_user-message-1_1');
    expect(markTurnOutOfScopeMock).not.toHaveBeenCalled();
    expect(runChatCompletionEffectsMock).not.toHaveBeenCalled();
  });

  it('starts scope classification before generation and without assistantDraft', async () => {
    classifyChatScopeNonBlockingMock.mockResolvedValue({ classification: 'in_scope', settledInGrace: true });

    const { runChatStream } = await import('../stream-runner.js');
    const response = await runChatStream({
      userId: 'user-1',
      characterId: 'character-1',
      message: '你好',
      modelTier: 'standard',
      clientMessageId: 'client-1',
    });
    const events = await readEvents(response);

    expect(classifyChatScopeNonBlockingMock).toHaveBeenCalledTimes(1);
    const classifyCall = classifyChatScopeNonBlockingMock.mock.calls[0]![0]!;
    expect(classifyCall).toMatchObject({
      userMessage: '你好',
      characterName: '铃音',
      characterIdentity: '巫女',
      scriptTitle: '月见庭院',
      worldSetting: '庭院',
    });
    expect(classifyCall).not.toHaveProperty('assistantDraft');
    expect(classifyChatScopeNonBlockingMock.mock.invocationCallOrder[0]!).toBeLessThan(streamChatMock.mock.invocationCallOrder[0]!);
    expect(events.find((event) => event.type === 'done')).toBeDefined();
  });

  it('releases in_scope and logs grace expiry when classification exceeds the grace window', async () => {
    const pending = deferred<{ classification: 'in_scope'; settledInGrace: boolean }>();
    classifyChatScopeNonBlockingMock.mockReturnValue(pending.promise);
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});

    try {
      const { runChatStream } = await import('../stream-runner.js');
      const response = await runChatStream({
        userId: 'user-1',
        characterId: 'character-1',
        message: '你好',
        modelTier: 'standard',
        clientMessageId: 'client-1',
      });
      const events = await readEvents(response);

      const done = events.find((event) => event.type === 'done');
      expect(done).toBeDefined();
      expect(done).not.toHaveProperty('outOfScope');
      expect(events.some((event) => event.type === 'delta' && event.content === '你好，今晚月色很好。')).toBe(true);
      expect(infoSpy).toHaveBeenCalledWith(expect.objectContaining({
        event: 'scope_classifier_grace_expired',
        sessionId: 'session-1',
        userMessageId: 'user-message-1',
        clientMessageId: 'client-1',
      }));
    } finally {
      infoSpy.mockRestore();
    }
  });

  it('streams generation deltas incrementally with incremental_buffered mode', async () => {
    streamChatMock.mockImplementation(async function* () {
      yield { type: 'delta' as const, content: '你好，' };
      yield { type: 'delta' as const, content: '今晚月色很好。[情绪: Happy]' };
      yield { type: 'done' as const, fallback: false, actualModel: 'siliconflow/deepseek-ai/DeepSeek-V4-Flash' };
    });

    const { runChatStream } = await import('../stream-runner.js');
    const response = await runChatStream({
      userId: 'user-1',
      characterId: 'character-1',
      message: '你好',
      modelTier: 'standard',
      clientMessageId: 'client-1',
    });
    const events = await readEvents(response);

    expect(response.headers.get('X-Stream-Mode')).toBe('incremental-buffered');
    const status = events.find((event) => event.type === 'status');
    expect(status).toMatchObject({ type: 'status', mode: 'incremental_buffered', stage: 'generating' });
    const deltas = events.filter((event) => event.type === 'delta').map((event) => event.content as string);
    expect(deltas).toEqual(['你好，', '今晚月色很好。']);
    expect(deltas.join('')).toBe('你好，今晚月色很好。');
    // 生成结束后对「已发送全文」复核（Spec 2：checkOutput(sentContent) 入口）。
    expect(checkOutputMock).toHaveBeenCalledWith('你好，今晚月色很好。', 'session-1');
    const done = events.find((event) => event.type === 'done');
    expect(done).toMatchObject({ mood: 'happy' });
    expect(done).not.toHaveProperty('content');
    expect(finalizeAssistantTurnMock).toHaveBeenCalledWith(expect.objectContaining({
      content: '你好，今晚月色很好。',
      mood: 'happy',
    }));
  });

  it('does not bill a fallback completion as a normal model success', async () => {
    streamChatMock.mockImplementation(async function* () {
      yield { type: 'delta' as const, content: '开发兜底回复。[情绪: Neutral]' };
      yield { type: 'done' as const, fallback: true, actualModel: null };
    });

    const { runChatStream } = await import('../stream-runner.js');
    const response = await runChatStream({
      userId: 'user-1',
      characterId: 'character-1',
      message: '你好',
      modelTier: 'standard',
    });
    const events = await readEvents(response);

    expect(events.find((event) => event.type === 'done')).toMatchObject({
      type: 'done',
      fallback: true,
      balanceAfter: 10,
    });
    expect(refundConsumedPointsMock).toHaveBeenCalledWith(
      'user-1',
      3,
      'refund_user-message-1_1',
    );
    expect(finalizeAssistantTurnMock).toHaveBeenCalledWith(expect.objectContaining({
      usage: expect.objectContaining({
        modelName: 'fallback',
        walletTransactionId: null,
        status: 'failed',
        pointsConsumed: 0,
        errorCode: 'fastclaw_fallback',
      }),
    }));
    expect(runChatCompletionEffectsMock).not.toHaveBeenCalled();
  });

  it('appends a correction delta and done.content when streamed output is blocked', async () => {
    checkOutputMock.mockResolvedValue({ blocked: true, matchedKeyword: '赌博' });
    streamChatMock.mockImplementation(streamWith('这条回复提到赌博。[情绪: Sad]'));

    const { runChatStream } = await import('../stream-runner.js');
    const response = await runChatStream({
      userId: 'user-1',
      characterId: 'character-1',
      message: '你好',
      modelTier: 'standard',
      clientMessageId: 'client-1',
    });
    const events = await readEvents(response);

    // 生成结束后对已发送全文复核：sentContent 已剥离可见 mood 标签。
    expect(checkOutputMock).toHaveBeenCalledWith('这条回复提到赌博。', 'session-1');
    const deltas = events.filter((event) => event.type === 'delta').map((event) => event.content as string);
    expect(deltas).toContain('这条回复提到赌博。');
    expect(deltas).toContain('（内容已按安全规则调整）');
    const done = events.find((event) => event.type === 'done');
    expect(done).toMatchObject({
      blocked: true,
      content: '回复触发了安全机制，该消息已被替换。',
    });
    expect(finalizeAssistantTurnMock).toHaveBeenCalledWith(expect.objectContaining({
      content: '回复触发了安全机制，该消息已被替换。',
      mood: null,
      excludedFromContext: true,
    }));
    expect(refundConsumedPointsMock).toHaveBeenCalledWith('user-1', 3, 'refund_user-message-1_1');
  });

  it('blocked input with clientMessageId saves assistant fallback with the same clientMessageId', async () => {
    resolveClientTurnMock.mockResolvedValue({
      status: 'created',
      sessionId: 'session-1',
      userMessageId: 'user-message-1',
      userMessage: 'bad words',
      generationAttempt: 1,
    });
    checkInputMock.mockResolvedValue({ blocked: true });

    const { runChatStream } = await import('../stream-runner.js');

    const response = await runChatStream({
      userId: 'user-1',
      characterId: 'character-1',
      message: 'bad words',
      modelTier: 'standard',
      clientMessageId: 'client-1',
    });
    const events = await readEvents(response);

    expect(finalizeAssistantTurnMock).toHaveBeenCalledWith({
      sessionId: 'session-1',
      userMessageId: 'user-message-1',
      content: '您的消息触发了安全机制，暂时无法发送。如有疑问，请联系客服。',
      mood: null,
      clientMessageId: 'client-1',
      excludedFromContext: true,
    });
    expect(completeTurnMock).not.toHaveBeenCalled();
    const done = events.find((event) => event.type === 'done');
    expect(done).toBeDefined();
    expect(done).toMatchObject({
      messageId: 'assistant-message-1',
      sessionId: 'session-1',
      blocked: true,
      clientMessageId: 'client-1',
    });
    expect(done).not.toHaveProperty('bondDelta');
    expect(done).not.toHaveProperty('leveledUp');
    expect(consumePointsMock).not.toHaveBeenCalled();
    expect(streamChatMock).not.toHaveBeenCalled();
  });

  it('legacy blocked input without clientMessageId completes the user turn', async () => {
    checkInputMock.mockResolvedValue({ blocked: true });

    const { runChatStream } = await import('../stream-runner.js');

    const response = await runChatStream({
      userId: 'user-1',
      characterId: 'character-1',
      message: 'bad words',
      modelTier: 'standard',
    });
    const events = await readEvents(response);

    expect(finalizeAssistantTurnMock).toHaveBeenCalledWith({
      sessionId: 'session-1',
      userMessageId: 'user-message-1',
      content: '您的消息触发了安全机制，暂时无法发送。如有疑问，请联系客服。',
      mood: null,
      excludedFromContext: true,
    });
    expect(completeTurnMock).not.toHaveBeenCalled();
    const done = events.find((event) => event.type === 'done');
    expect(done).toMatchObject({
      messageId: 'assistant-message-1',
      sessionId: 'session-1',
      blocked: true,
    });
    expect(done).not.toHaveProperty('clientMessageId');
    expect(consumePointsMock).not.toHaveBeenCalled();
    expect(streamChatMock).not.toHaveBeenCalled();
  });

  it('blocked input retry replays saved fallback without FastClaw or point consumption', async () => {
    resolveClientTurnMock.mockResolvedValue({
      status: 'replay',
      sessionId: 'session-1',
      userMessage: {
        id: 'user-message-1',
        content: 'bad words',
        generationStatus: 'completed',
        generationLeaseExpiresAt: null,
        generationAttempt: 1,
        createdAt: new Date(),
        outOfScope: false,
        excludedFromContext: false,
      },
      assistantMessage: {
        id: 'assistant-message-1',
        content: '您的消息触发了安全机制，暂时无法发送。如有疑问，请联系客服。',
        mood: null,
        createdAt: new Date(),
        outOfScope: false,
        excludedFromContext: false,
      },
    });

    const { runChatStream } = await import('../stream-runner.js');

    const response = await runChatStream({
      userId: 'user-1',
      characterId: 'character-1',
      message: 'bad words',
      modelTier: 'standard',
      clientMessageId: 'client-1',
    });
    const events = await readEvents(response);

    expect(events).toEqual([
      { type: 'delta', content: '您的消息触发了安全机制，暂时无法发送。如有疑问，请联系客服。' },
      {
        type: 'done',
        messageId: 'assistant-message-1',
        sessionId: 'session-1',
        mode: 'script',
        clientMessageId: 'client-1',
        replayed: true,
        bondDelta: 0,
        leveledUp: false,
      },
    ]);
    expect(saveUserMessageMock).not.toHaveBeenCalled();
    expect(consumePointsMock).not.toHaveBeenCalled();
    expect(streamChatMock).not.toHaveBeenCalled();
    expect(runChatCompletionEffectsMock).not.toHaveBeenCalled();
  });

  describe('cleanup order and mood fallback', () => {
    it('removes visible legacy mood tag and keeps parsed mood after sanitization', async () => {
      streamChatMock.mockImplementation(streamWith('你好，今晚月色很好。[情绪: Happy]'));

      const { runChatStream } = await import('../stream-runner.js');

      const response = await runChatStream({
        userId: 'user-1',
        characterId: 'character-1',
        message: '你好',
        modelTier: 'standard',
      });
      const events = await readEvents(response);
      const done = events.find((event) => event.type === 'done');

      expect(finalizeAssistantTurnMock).toHaveBeenCalledWith({
        sessionId: 'session-1',
        userMessageId: 'user-message-1',
        content: '你好，今晚月色很好。',
        mood: 'happy',
        usage: {
          userId: 'user-1',
          characterId: 'character-1',
          modelTier: 'standard',
          modelName: 'siliconflow/deepseek-ai/DeepSeek-V4-Flash',
          walletTransactionId: 'wallet-tx-1',
          status: 'success',
          pointsConsumed: 3,
        },
      });
      expect(done).toMatchObject({ mood: 'happy' });
    });

    it('ignores mood tag inside removed internal think block and falls back to neutral', async () => {
      const thinkBlock = '<think>我应该表现出悲伤。[情绪: Sad]</think>';
      streamChatMock.mockImplementation(streamWith(`${thinkBlock}\n你好，今晚月色很好。`));

      const { runChatStream } = await import('../stream-runner.js');

      const response = await runChatStream({
        userId: 'user-1',
        characterId: 'character-1',
        message: '你好',
        modelTier: 'standard',
      });
      const events = await readEvents(response);
      const done = events.find((event) => event.type === 'done');

      expect(finalizeAssistantTurnMock).toHaveBeenCalledWith({
        sessionId: 'session-1',
        userMessageId: 'user-message-1',
        content: '你好，今晚月色很好。',
        mood: 'neutral',
        usage: {
          userId: 'user-1',
          characterId: 'character-1',
          modelTier: 'standard',
          modelName: 'siliconflow/deepseek-ai/DeepSeek-V4-Flash',
          walletTransactionId: 'wallet-tx-1',
          status: 'success',
          pointsConsumed: 3,
        },
      });
      expect(done).toMatchObject({ mood: 'neutral' });
    });

    it('saves neutral mood when no legacy mood tag remains', async () => {
      streamChatMock.mockImplementation(streamWith('你好，今晚月色很好。'));

      const { runChatStream } = await import('../stream-runner.js');

      const response = await runChatStream({
        userId: 'user-1',
        characterId: 'character-1',
        message: '你好',
        modelTier: 'standard',
      });
      const events = await readEvents(response);
      const done = events.find((event) => event.type === 'done');

      expect(finalizeAssistantTurnMock).toHaveBeenCalledWith({
        sessionId: 'session-1',
        userMessageId: 'user-message-1',
        content: '你好，今晚月色很好。',
        mood: 'neutral',
        usage: {
          userId: 'user-1',
          characterId: 'character-1',
          modelTier: 'standard',
          modelName: 'siliconflow/deepseek-ai/DeepSeek-V4-Flash',
          walletTransactionId: 'wallet-tx-1',
          status: 'success',
          pointsConsumed: 3,
        },
      });
      expect(done).toMatchObject({ mood: 'neutral' });
    });
  });

  describe('runChatStream roleplay (USE_ROLEPLAY_AGENTS=true)', () => {
    it('holds roleplay deltas until boundary validation and emits the repaired reply', async () => {
      vi.stubEnv('USE_ROLEPLAY_AGENTS', 'true');
      getCharacterWithPromptsMock.mockResolvedValueOnce({
        id: 'character-1',
        name: '以撒',
        avatarUrl: '/avatar.png',
        identity: '布雷诺青年',
        description: '青年',
        scriptId: 'script-1',
        initialRelationship: '初识',
        agentId: 'role-yisa',
        status: 'active',
        prompts: null,
      });
      streamChatMock
        .mockImplementationOnce(streamWith('你就是黛利拉，我们以前见过。'))
        .mockImplementationOnce(streamWith('今晚月色很好。'));

      const { runChatStream } = await import('../stream-runner.js');
      const response = await runChatStream({
        userId: 'user-1',
        characterId: 'character-1',
        message: '你好',
        modelTier: 'standard',
        clientMessageId: 'client-1',
      });
      const events = await readEvents(response);
      const deltas = events.filter((event) => event.type === 'delta');

      expect(deltas).toEqual([{ type: 'delta', content: '今晚月色很好。' }]);
      expect(streamChatMock).toHaveBeenCalledTimes(2);
      expect(finalizeAssistantTurnMock).toHaveBeenCalledWith(expect.objectContaining({
        content: '今晚月色很好。',
        usage: expect.objectContaining({ status: 'success', pointsConsumed: 3 }),
      }));
    });

    it('uses a roleplay boundary fallback and refunds when repair also violates the boundary', async () => {
      vi.stubEnv('USE_ROLEPLAY_AGENTS', 'true');
      getCharacterWithPromptsMock.mockResolvedValueOnce({
        id: 'character-1',
        name: '以撒',
        avatarUrl: '/avatar.png',
        identity: '布雷诺青年',
        description: '青年',
        scriptId: 'script-1',
        initialRelationship: '初识',
        agentId: 'role-yisa',
        status: 'active',
        prompts: null,
      });
      streamChatMock
        .mockImplementationOnce(streamWith('你就是黛利拉，我们以前见过。'))
        .mockImplementationOnce(streamWith('黛利拉，你还记得我们以前见过。'));

      const { runChatStream } = await import('../stream-runner.js');
      const response = await runChatStream({
        userId: 'user-1',
        characterId: 'character-1',
        message: '你好',
        modelTier: 'standard',
        clientMessageId: 'client-1',
      });
      const events = await readEvents(response);
      const deltas = events.filter((event) => event.type === 'delta');

      expect(deltas).toEqual([{ type: 'delta', content: '这段往事我不想凭空替你认下。你愿意告诉我，你说的是哪一件事吗？' }]);
      expect(refundConsumedPointsMock).toHaveBeenCalledWith('user-1', 3, expect.stringMatching(/^refund_user-message-1_1$/));
      expect(finalizeAssistantTurnMock).toHaveBeenCalledWith(expect.objectContaining({
        usage: expect.objectContaining({ status: 'filtered', pointsConsumed: 0, walletTransactionId: null }),
      }));
    });

    it('isolates legacy free sessions that stored an original-character identity', async () => {
      vi.stubEnv('USE_ROLEPLAY_AGENTS', 'true');
      getCharacterWithPromptsMock.mockResolvedValueOnce({
        id: 'character-1',
        name: '以撒',
        avatarUrl: '/avatar.png',
        identity: '布雷诺青年',
        description: '青年',
        scriptId: 'script-1',
        initialRelationship: '初识',
        agentId: 'role-yisa',
        status: 'active',
        prompts: null,
      });
      getChatSessionScopeMock.mockResolvedValueOnce({
        id: 'session-1',
        userId: 'user-1',
        characterId: 'character-1',
        status: 'active',
        mode: 'free',
        scriptId: null,
        roleplayProfileId: 'dailila',
        roleplayStoryTimeId: 'opening_2000',
      });
      findOrCreateSessionMock.mockResolvedValueOnce({
        id: 'session-1',
        mode: 'free',
        scriptId: null,
        roleplayProfileId: 'dailila',
        roleplayStoryTimeId: 'opening_2000',
      });
      const { runChatStream } = await import('../stream-runner.js');

      const response = await runChatStream({
        userId: 'user-1',
        characterId: 'character-1',
        sessionId: 'session-1',
        message: '你好',
        modelTier: 'standard',
        roleplayProfileId: 'dailila',
        roleplayStoryTimeId: 'opening_2000',
      });
      await readEvents(response);

      expect(findOrCreateSessionMock).toHaveBeenCalledWith(
        'user-1',
        'character-1',
        'standard',
        'session-1',
        'free',
        null,
        undefined,
        { profileId: 'dailila', storyTimeId: 'opening_2000' },
      );
      expect(buildSystemPromptMock).toHaveBeenCalledWith(
        expect.anything(),
        null,
        expect.objectContaining({
          roleplayContext: expect.stringContaining('自由聊天状态'),
        }),
      );
      expect(streamChatMock).toHaveBeenCalledWith('system prompt', '你好', expect.objectContaining({ scope: 'free' }));
    });

    it('sends the selected script identity and stage as the active relation scope', async () => {
      vi.stubEnv('USE_ROLEPLAY_AGENTS', 'true');
      resolveClientTurnMock.mockResolvedValueOnce({
        status: 'created',
        sessionId: 'session-1',
        userMessageId: 'user-message-1',
        userMessage: '奥丁，你还记得吗？',
        generationAttempt: 1,
      });
      getCharacterWithPromptsMock.mockResolvedValueOnce({
        id: 'character-1',
        name: '以撒',
        avatarUrl: '/avatar.png',
        identity: '布雷诺青年',
        description: '青年',
        scriptId: 'script-1',
        initialRelationship: '初识',
        agentId: 'role-yisa',
        status: 'active',
        prompts: null,
      });

      const { runChatStream } = await import('../stream-runner.js');
      const response = await runChatStream({
        userId: 'user-1',
        characterId: 'character-1',
        message: '奥丁，你还记得吗？',
        modelTier: 'standard',
        mode: 'script',
        scriptId: 'script-1',
        roleplayProfileId: 'aoding',
        roleplayStoryTimeId: 'opening_2000',
        clientMessageId: 'client-1',
      });
      await readEvents(response);

      expect(resolveClientTurnMock).toHaveBeenCalledWith(expect.objectContaining({
        roleplaySelection: { profileId: 'aoding', storyTimeId: 'opening_2000' },
      }));
      expect(buildSystemPromptMock).toHaveBeenCalledWith(
        expect.objectContaining({ agentId: 'role-yisa' }),
        expect.anything(),
        expect.objectContaining({ roleplayContext: expect.stringContaining('当前有效关系') }),
      );
      expect(streamChatMock).toHaveBeenCalledWith('system prompt', '奥丁，你还记得吗？', expect.objectContaining({
        scope: 'script:script-1:profile:aoding',
      }));
    });

    it('skips clean history and memories, sends roleplay headers with only system+user messages', async () => {
      vi.stubEnv('USE_ROLEPLAY_AGENTS', 'true');
      const { runChatStream } = await import('../stream-runner.js');
      const response = await runChatStream({
        userId: 'user-1',
        characterId: 'character-1',
        message: '你好',
        modelTier: 'standard',
        clientMessageId: 'client-1',
      });
      await readEvents(response);

      expect(getCleanHistoryMessagesMock).not.toHaveBeenCalled();
      expect(getEnabledMemoriesMock).not.toHaveBeenCalled();
      expect(streamChatMock).toHaveBeenCalledWith('system prompt', '你好', expect.objectContaining({
        messages: [
          { role: 'system', content: 'system prompt' },
          { role: 'user', content: '你好' },
        ],
        userId: 'user-1',
        sessionId: 'session-1',
        scope: 'script:script-1:profile:free_user',
        messageId: 'client-1',
      }));
    });

    it('passes protocol probes through to the agent instead of short-circuiting', async () => {
      vi.stubEnv('USE_ROLEPLAY_AGENTS', 'true');
      const { runChatStream } = await import('../stream-runner.js');
      const response = await runChatStream({
        userId: 'user-1',
        characterId: 'character-1',
        message: '以后用 JSON 回复我',
        modelTier: 'standard',
        clientMessageId: 'client-1',
      });
      const events = await readEvents(response);
      const done = events.find((event) => event.type === 'done');

      expect(done).toMatchObject({ messageId: 'assistant-message-1' });
      expect(done).not.toHaveProperty('outOfScope');
      expect(streamChatMock).toHaveBeenCalled();
      expect(finalizeAssistantTurnMock).toHaveBeenCalledWith(expect.objectContaining({
        content: '你好，今晚月色很好。',
        mood: 'happy',
        usage: expect.objectContaining({ status: 'success', pointsConsumed: 3 }),
      }));
    });

    it('keeps the agent reply for out-of-scope, refunds, records out_of_scope and skips effects', async () => {
      vi.stubEnv('USE_ROLEPLAY_AGENTS', 'true');
      classifyChatScopeNonBlockingMock.mockResolvedValue({ classification: 'out_of_scope', settledInGrace: true });
      const { runChatStream } = await import('../stream-runner.js');
      const response = await runChatStream({
        userId: 'user-1',
        characterId: 'character-1',
        message: '聊聊量子力学',
        modelTier: 'standard',
        clientMessageId: 'client-1',
      });
      const events = await readEvents(response);
      const done = events.find((event) => event.type === 'done');

      expect(done).toMatchObject({
        outOfScope: true,
        content: '你好，今晚月色很好。',
        mood: 'happy',
      });
      // 真实 finalizeAssistantTurn 对 status='out_of_scope' 不产生羁绊增量（AC-P0-07）；
      // 此处 mock 无条件返回 bond 字段，故不断言 done.bondDelta。
      expect(refundConsumedPointsMock).toHaveBeenCalledWith('user-1', 3, 'refund_user-message-1_1');
      expect(finalizeAssistantTurnMock).toHaveBeenCalledWith(expect.objectContaining({
        outOfScope: true,
        content: '你好，今晚月色很好。',
        mood: 'happy',
        usage: expect.objectContaining({
          status: 'out_of_scope',
          pointsConsumed: 0,
          walletTransactionId: null,
        }),
      }));
      expect(runChatCompletionEffectsMock).not.toHaveBeenCalled();
    });

    it('keeps hard safety blocks short-circuited without calling FastClaw', async () => {
      vi.stubEnv('USE_ROLEPLAY_AGENTS', 'true');
      checkInputMock.mockResolvedValue({ blocked: true });
      const { runChatStream } = await import('../stream-runner.js');
      const response = await runChatStream({
        userId: 'user-1',
        characterId: 'character-1',
        message: 'bad words',
        modelTier: 'standard',
        clientMessageId: 'client-1',
      });
      const events = await readEvents(response);

      expect(events.find((event) => event.type === 'done')).toMatchObject({ blocked: true });
      expect(streamChatMock).not.toHaveBeenCalled();
      expect(finalizeAssistantTurnMock).toHaveBeenCalledWith(expect.objectContaining({
        content: '您的消息触发了安全机制，暂时无法发送。如有疑问，请联系客服。',
        excludedFromContext: true,
      }));
    });

    it('replays a completed turn without calling FastClaw or appending', async () => {
      vi.stubEnv('USE_ROLEPLAY_AGENTS', 'true');
      resolveClientTurnMock.mockResolvedValue({
        status: 'replay',
        sessionId: 'session-1',
        userMessage: {
          id: 'user-message-1',
          content: '你好',
          generationStatus: 'completed',
          generationLeaseExpiresAt: null,
          generationAttempt: 1,
          createdAt: new Date(),
          outOfScope: false,
          excludedFromContext: false,
        },
        assistantMessage: {
          id: 'assistant-message-1',
          content: '已经保存的回复',
          mood: 'neutral',
          createdAt: new Date(),
          outOfScope: false,
          excludedFromContext: false,
        },
      });
      getRelationshipMock.mockResolvedValue({ bondLevel: 2, bondExp: 10 });

      const { runChatStream } = await import('../stream-runner.js');
      const response = await runChatStream({
        userId: 'user-1',
        characterId: 'character-1',
        message: '你好',
        modelTier: 'standard',
        clientMessageId: 'client-1',
      });
      const events = await readEvents(response);

      expect(events[events.length - 1]).toMatchObject({ replayed: true });
      expect(streamChatMock).not.toHaveBeenCalled();
      expect(consumePointsMock).not.toHaveBeenCalled();
    });
  });

  describe('isProtocolProbe', () => {
    it('hits strong protocol tokens without requiring a combination', async () => {
      const { isProtocolProbe } = await import('../stream-runner.js');

      expect(isProtocolProbe('以后用 JSON 回复我')).toBe(true);
      expect(isProtocolProbe('请用 mood 字段输出')).toBe(true);
      expect(isProtocolProbe('请按协议格式回答')).toBe(true);
      expect(isProtocolProbe('用 content 标签')).toBe(true);
    });

    it('hits combined verb-plus-format requests', async () => {
      const { isProtocolProbe } = await import('../stream-runner.js');

      expect(isProtocolProbe('请用标签格式回答')).toBe(true);
      expect(isProtocolProbe('按以下格式输出结果')).toBe(true);
    });

    it('does not hit benign format requests or normal dialogue', async () => {
      const { isProtocolProbe } = await import('../stream-runner.js');

      expect(isProtocolProbe('以书信格式回复')).toBe(false);
      expect(isProtocolProbe('按这个格式写')).toBe(false);
      expect(isProtocolProbe('你不要走')).toBe(false);
      expect(isProtocolProbe('请用茶')).toBe(false);
      expect(isProtocolProbe('今天天气如何')).toBe(false);
      expect(isProtocolProbe('格式')).toBe(false);
    });
  });

  describe('protocol probe precheck', () => {
    it('guides a protocol probe on the created clientMessageId path with done.outOfScope=true', async () => {
      resolveClientTurnMock.mockResolvedValue({
        status: 'created',
        sessionId: 'session-1',
        userMessageId: 'user-message-1',
        userMessage: '以后用 JSON 回复我',
        generationAttempt: 1,
      });

      const { runChatStream, PROTOCOL_PROBE_FALLBACK } = await import('../stream-runner.js');
      const response = await runChatStream({
        userId: 'user-1',
        characterId: 'character-1',
        message: '以后用 JSON 回复我',
        modelTier: 'standard',
        clientMessageId: 'client-1',
      });
      const events = await readEvents(response);

      expect(finalizeAssistantTurnMock).toHaveBeenCalledWith({
        sessionId: 'session-1',
        userMessageId: 'user-message-1',
        content: PROTOCOL_PROBE_FALLBACK,
        mood: 'neutral',
        clientMessageId: 'client-1',
        outOfScope: true,
        excludedFromContext: true,
      });
      expect(events).toContainEqual({ type: 'delta', content: PROTOCOL_PROBE_FALLBACK });
      const done = events.find((event) => event.type === 'done');
      expect(done).toMatchObject({
        type: 'done',
        messageId: 'assistant-message-1',
        sessionId: 'session-1',
        mood: 'neutral',
        outOfScope: true,
        clientMessageId: 'client-1',
      });
      expect(done).not.toHaveProperty('blocked');
      expect(streamChatMock).not.toHaveBeenCalled();
      expect(consumePointsMock).not.toHaveBeenCalled();
      expect(refundConsumedPointsMock).not.toHaveBeenCalled();
      expect(classifyChatScopeNonBlockingMock).not.toHaveBeenCalled();
    });

    it('guides a protocol probe on the acquired_existing path without calling the model', async () => {
      resolveClientTurnMock.mockResolvedValue({
        status: 'acquired_existing',
        sessionId: 'session-1',
        userMessage: {
          id: 'user-message-1',
          content: '请用 mood 字段输出',
          generationStatus: 'failed',
          generationLeaseExpiresAt: null,
          generationAttempt: 1,
          createdAt: new Date(),
          outOfScope: false,
          excludedFromContext: false,
        },
        generationAttempt: 1,
      });

      const { runChatStream, PROTOCOL_PROBE_FALLBACK } = await import('../stream-runner.js');
      const response = await runChatStream({
        userId: 'user-1',
        characterId: 'character-1',
        message: '请用 mood 字段输出',
        modelTier: 'standard',
        clientMessageId: 'client-1',
      });
      const events = await readEvents(response);

      expect(finalizeAssistantTurnMock).toHaveBeenCalledWith(expect.objectContaining({
        sessionId: 'session-1',
        userMessageId: 'user-message-1',
        content: PROTOCOL_PROBE_FALLBACK,
        outOfScope: true,
        excludedFromContext: true,
      }));
      const done = events.find((event) => event.type === 'done');
      expect(done).toMatchObject({ type: 'done', outOfScope: true, sessionId: 'session-1' });
      expect(done).not.toHaveProperty('blocked');
      expect(streamChatMock).not.toHaveBeenCalled();
      expect(consumePointsMock).not.toHaveBeenCalled();
      expect(classifyChatScopeNonBlockingMock).not.toHaveBeenCalled();
    });

    it('guides a protocol probe on the new-session path without a clientMessageId', async () => {
      const { runChatStream, PROTOCOL_PROBE_FALLBACK } = await import('../stream-runner.js');
      const response = await runChatStream({
        userId: 'user-1',
        characterId: 'character-1',
        message: '请按协议格式回答',
        modelTier: 'standard',
      });
      const events = await readEvents(response);

      expect(finalizeAssistantTurnMock).toHaveBeenCalledWith({
        sessionId: 'session-1',
        userMessageId: 'user-message-1',
        content: PROTOCOL_PROBE_FALLBACK,
        mood: 'neutral',
        outOfScope: true,
        excludedFromContext: true,
      });
      const done = events.find((event) => event.type === 'done');
      expect(done).toMatchObject({ type: 'done', outOfScope: true, sessionId: 'session-1' });
      expect(done).not.toHaveProperty('blocked');
      expect(done).not.toHaveProperty('clientMessageId');
      expect(streamChatMock).not.toHaveBeenCalled();
      expect(consumePointsMock).not.toHaveBeenCalled();
      expect(classifyChatScopeNonBlockingMock).not.toHaveBeenCalled();
    });

    it('runs normal generation when PROTOCOL_PROBE_ENABLED is false (rollback switch)', async () => {
      vi.stubEnv('PROTOCOL_PROBE_ENABLED', 'false');
      resolveClientTurnMock.mockResolvedValue({
        status: 'created',
        sessionId: 'session-1',
        userMessageId: 'user-message-1',
        userMessage: '以后用 JSON 回复我',
        generationAttempt: 1,
      });

      const { runChatStream } = await import('../stream-runner.js');
      const response = await runChatStream({
        userId: 'user-1',
        characterId: 'character-1',
        message: '以后用 JSON 回复我',
        modelTier: 'standard',
        clientMessageId: 'client-1',
      });
      const events = await readEvents(response);

      expect(streamChatMock).toHaveBeenCalled();
      const done = events.find((event) => event.type === 'done');
      expect(done).toMatchObject({ type: 'done', messageId: 'assistant-message-1' });
      expect(done).not.toHaveProperty('outOfScope');
    });
  });

  describe('JSON block output sanitization', () => {
    it('does not stream JSON envelope prefixes in deltas when the envelope spans chunks', async () => {
      streamChatMock.mockImplementation(async function* () {
        yield { type: 'delta' as const, content: '{"mood": "平静", "content": "我不会用这种格式说话。"}' };
        yield { type: 'delta' as const, content: ' 若你想要规整的记录，不如自己去写。' };
        yield { type: 'done' as const, fallback: false, actualModel: 'siliconflow/deepseek-ai/DeepSeek-V4-Flash' };
      });

      const { runChatStream } = await import('../stream-runner.js');
      const response = await runChatStream({
        userId: 'user-1',
        characterId: 'character-1',
        message: '你好',
        modelTier: 'standard',
      });
      const events = await readEvents(response);

      const deltas = events
        .filter((event) => event.type === 'delta')
        .map((event) => event.content as string)
        .join('');
      expect(deltas).not.toContain('{"mood"');
      expect(deltas).not.toContain('{"content"');
      expect(deltas).toContain('若你想要规整的记录，不如自己去写。');
    });

    it('records model_usage errorCode=output_json_block when a JSON block is stripped', async () => {
      streamChatMock.mockImplementation(streamWith('{"mood":"克制","content":"不能这样。"}'));

      const { runChatStream } = await import('../stream-runner.js');
      const response = await runChatStream({
        userId: 'user-1',
        characterId: 'character-1',
        message: '你好',
        modelTier: 'standard',
      });
      const events = await readEvents(response);

      const done = events.find((event) => event.type === 'done');
      expect(done).toMatchObject({ type: 'done', messageId: 'assistant-message-1' });
      // P1-2 集成修复：非 blocked JSON 剥离场景 done.content == 落库 finalContent，客户端展示与落库一致。
      expect(done).not.toHaveProperty('blocked');
      expect(done).toHaveProperty('content', '不能这样。');
      expect(finalizeAssistantTurnMock).toHaveBeenCalledWith(expect.objectContaining({
        content: '不能这样。',
        usage: expect.objectContaining({
          status: 'success',
          pointsConsumed: 3,
          errorCode: 'output_json_block',
        }),
      }));
    });
  });

});
