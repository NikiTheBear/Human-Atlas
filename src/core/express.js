/* ============================================================
   express.js — 28 题「初见微光」极速模式

   设计要点：
   1. 题目不复制，只引用原卷题目 id。作答完成后写回**原卷**的
      answersByVolume，因此与十六卷完整模式 100% 互通：
       · 极速版答过的题，进完整卷时自动显示为已答
       · 完整卷答过的题，进极速版时自动跳过
   2. 会话期间答案暂存在 state.answersByVolume.__express 这个
      虚拟桶里，避免污染任何真实卷的「进度」与「完成度」。
   3. 极速模式不写 completedVolumes，因此不会误触发跨卷解锁门槛。
   ============================================================ */

export const EXPRESS_BUCKET = '__express';

/** 主题切面微诊断（每组 10 题 · 从十六卷精选真实题目，共用写回机制） */
export const THEMATIC_PACKS = [
  {
    id: 'rel',
    title: '亲密与依恋剧本',
    badge: '亲密 · 10 题',
    subtitle: '10 题 · 约 2 分钟',
    estimated_minutes: 2,
    intro: '聚焦依恋防线、早期退让图式与亲密冲突中的真实第一反应。做完即可生成 HA4 存档码用于合盘，作答自动同步至对应正卷。',
    questions: [
      'v7_q01', 'v7_q02', 'v7_q04', 'v7_q05',
      'v13_q01', 'v13_q02', 'v13_q05',
      'v15_q01', 'v15_q02', 'v15_q05',
    ],
  },
  {
    id: 'pressure',
    title: '压力反应与情绪防御',
    badge: '抗压 · 10 题',
    subtitle: '10 题 · 约 2 分钟',
    estimated_minutes: 2,
    intro: '聚焦高压剧场、战逃冻结顺从反应、感官过载与内在完美主义陷阱。10 道高频情境题快速勾勒你的高压刹车线，作答自动同步至对应正卷。',
    questions: [
      'v7_q03', 'v7_q06', 'v8_q01', 'v8_q02', 'v8_q03',
      'v11_q01', 'v12_q02', 'v12_q05', 'v16_q01', 'v16_q04',
    ],
  },
  {
    id: 'drive',
    title: '内驱力、欲望与博弈',
    badge: '欲望 · 10 题',
    subtitle: '10 题 · 约 2 分钟',
    estimated_minutes: 2,
    intro: '聚焦精力分配、马基雅维利博弈感度、自主退路与金钱潜意识。适合快速洞察工作、财富与野心底色，作答自动同步至对应正卷。',
    questions: [
      'v3_q01', 'v3_q03', 'v3_q04', 'v3_q05',
      'v6_q01', 'v6_q02', 'v6_q03', 'v6_q05',
      'v14_q01', 'v14_q02',
    ],
  },
  {
    id: 'mind',
    title: '认知星盘与道德阵营',
    badge: '认知 · 10 题',
    subtitle: '10 题 · 约 2 分钟',
    estimated_minutes: 2,
    intro: '精选第二辑荣格八维认知功能、D&D 秩序良善阵营与哲学道德底线原题。约 2 分钟勾勒思维引擎与判断坐标，作答自动同步至对应正卷。',
    questions: [
      'v9_q01', 'v9_q03', 'v9_q04', 'v9_q07',
      'v10_q01', 'v10_q03', 'v10_q06',
      'v11_q01', 'v11_q05', 'v11_q09',
    ],
  },
  {
    id: 'wealth',
    title: '金钱脚本与时间观',
    badge: '财富 · 10 题',
    subtitle: '10 题 · 约 2 分钟',
    estimated_minutes: 2,
    intro: '精选金钱回避/崇拜/地位/警觉脚本、时间观、价值边界与安全退路原题。约 2 分钟透视财富心理与安全感结构，作答自动同步至对应正卷。',
    questions: [
      'v14_q01', 'v14_q02', 'v14_q05', 'v14_q06', 'v14_q08',
      'v4_q08', 'v4_q13', 'v4_q19',
      'v6_q02', 'v6_q05',
    ],
  },
];

export function getThematicPack(packId) {
  return packId ? THEMATIC_PACKS.find((p) => p.id === packId) || null : null;
}

/**
 * 由 EXPRESS 清单（或主题微诊断包）与原题库拼出一个虚拟卷对象。
 * 形态与 volumes/volX.json 完全一致，因此可以直接喂给 renderQuiz。
 */
export function buildExpressVolume(DATA, EXPRESS, packId = null) {
  const pack = getThematicPack(packId);
  const ids = pack ? pack.questions : (EXPRESS?.questions || []);
  const questions = [];

  for (const vol of Object.values(DATA.volumes)) {
    for (const q of vol.questions || []) {
      if (!ids.includes(q.id)) continue;
      questions.push({ ...q, _srcVol: vol.volume_id, _srcTitle: vol.title });
    }
  }
  // 按清单顺序排列，保证每次进入顺序一致
  questions.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));

  const dims = new Set();
  for (const q of questions) {
    for (const o of q.options || []) {
      Object.keys(o.effects || {}).forEach((k) => dims.add(k));
    }
    Object.keys(q.effects || {}).forEach((k) => dims.add(k));
    for (const it of q.items || []) {
      if (it.dim) dims.add(it.dim);
      Object.keys(it.effects || {}).forEach((k) => dims.add(k));
    }
    for (const v of q.values || []) {
      Object.keys(v.effects || {}).forEach((k) => dims.add(k));
    }
  }

  return {
    volume_id: pack ? `__express_pack_${pack.id}` : EXPRESS_BUCKET,
    packId: pack ? pack.id : null,
    packTitle: pack ? pack.title : null,
    introRoute: pack ? `#/express/pack/${pack.id}` : '#/express',
    quizRoute: pack ? `#/express/pack/${pack.id}/quiz` : '#/express/quiz',
    resultRoute: pack ? `#/express/pack/${pack.id}/result` : '#/express/result',
    index: 0,
    title: pack?.title || EXPRESS?.title || '初见微光',
    subtitle: pack?.subtitle || EXPRESS?.subtitle || '28 题 · 约 4 分钟',
    theme_color: '#9A7B45',
    estimated_minutes: pack?.estimated_minutes || EXPRESS?.estimated_minutes || 4,
    intro: pack?.intro || EXPRESS?.intro || '',
    dimensions: Array.from(dims),
    questions,
    isExpress: true,
  };
}

/** 该题是否已经在原卷里被答过 */
export function alreadyAnswered(state, srcVol, qid) {
  const rec = state.answersByVolume?.[srcVol]?.[qid];
  return Boolean(rec && !rec.draft && rec.value !== undefined);
}

/**
 * 进入极速模式前，把原卷里已答的题灌进虚拟桶。
 * 这样用户不会看到「已经答过的题又要再答一遍」。
 */
export function seedFromVolumes(state, expressVol) {
  const bucketId = expressVol?.volume_id || EXPRESS_BUCKET;
  const bucket = (state.answersByVolume[bucketId] ||= {});
  let seeded = 0;
  for (const q of expressVol.questions) {
    const src = state.answersByVolume?.[q._srcVol]?.[q.id];
    if (src && !src.draft && src.value !== undefined && bucket[q.id] === undefined) {
      bucket[q.id] = { ...src };
      seeded += 1;
    }
  }
  return seeded;
}

/**
 * 收卷：把虚拟桶里的答案按来源卷写回真实卷。
 * 写完删除虚拟桶，避免它出现在存档码维度之外的任何统计里。
 */
export function commitExpress(state, expressVol) {
  const bucketId = expressVol?.volume_id || EXPRESS_BUCKET;
  const bucket = state.answersByVolume[bucketId] || {};
  let moved = 0;

  for (const q of expressVol.questions) {
    const rec = bucket[q.id];
    if (!rec || rec.draft || rec.value === undefined) continue;
    const target = (state.answersByVolume[q._srcVol] ||= {});
    // 不覆盖已有有效作答（用户可能先做了完整卷）
    if (target[q.id] && !target[q.id].draft && target[q.id].value !== undefined) continue;
    target[q.id] = rec;
    if (state.telemetry && rec.ms) {
      state.telemetry[q.id] = {
        ...(state.telemetry[q.id] || {}),
        ms: rec.ms,
        changes: rec.changes || 0,
      };
    }
    moved += 1;
  }

  delete state.answersByVolume[bucketId];
  delete state.inProgress[bucketId];
  return moved;
}

/**
 * 清空 28 题极速版作答（含虚拟桶与已写回原卷的这批答案），
 * 并对被掏空导致不再完整的卷解除 completedVolumes 标记，保证真正能重做。
 */
export function resetExpress(state, expressVol, DATA = null) {
  const bucketId = expressVol?.volume_id || EXPRESS_BUCKET;
  delete state.answersByVolume[bucketId];
  delete state.inProgress[bucketId];
  const touchedVols = new Set();

  for (const q of expressVol.questions || []) {
    const src = state.answersByVolume?.[q._srcVol];
    if (src && q.id in src) {
      delete src[q.id];
      touchedVols.add(q._srcVol);
    }
    if (state.inProgress?.[q._srcVol]) {
      delete state.inProgress[q._srcVol];
    }
    if (state.telemetry && q.id in state.telemetry) {
      delete state.telemetry[q.id];
    }
  }

  if (Array.isArray(state.completedVolumes) && touchedVols.size) {
    state.completedVolumes = state.completedVolumes.filter((vid) => {
      if (!touchedVols.has(vid)) return true;
      const vol = DATA?.volumes?.[vid];
      if (!vol) return false;
      const ans = state.answersByVolume?.[vid] || {};
      const total = (vol.questions || []).length;
      const done = (vol.questions || []).filter((q) => ans[q.id] && !ans[q.id].draft && ans[q.id].value !== undefined).length;
      return total > 0 && done >= total;
    });
  }
}

/** 极速会话已答数（排除未完成草稿） */
export function expressProgress(state, expressVol) {
  const bucketId = expressVol?.volume_id || EXPRESS_BUCKET;
  const bucket = state.answersByVolume?.[bucketId] || {};
  const answered = expressVol.questions.filter((q) => {
    const rec = bucket[q.id];
    return Boolean(rec && !rec.draft && rec.value !== undefined);
  }).length;
  return { answered, total: expressVol.questions.length };
}

/** 本期极速作答覆盖了哪些维度（用于简报页脚） */
export function expressDimCoverage(expressVol) {
  const dims = new Set(expressVol.dimensions || []);
  return { count: dims.size, dims: Array.from(dims) };
}

/**
 * 预览重做极速版 / 主题快诊会波及哪些正卷（不修改 state）。
 * 用于「强确认退回」弹窗，明确展示受影响的题目数与将被取消「已归档」的正卷清单。
 */
export function previewResetExpress(state, expressVol, DATA = null) {
  const bucketId = expressVol?.volume_id || EXPRESS_BUCKET;
  const bucket = state?.answersByVolume?.[bucketId] || {};
  const completedSet = new Set(state?.completedVolumes || []);
  const byVol = new Map();
  let affectedAnswers = 0;

  for (const q of expressVol?.questions || []) {
    const inBucket = bucket[q.id];
    const inSrc = state?.answersByVolume?.[q._srcVol]?.[q.id];
    const hasBucketAns = Boolean(inBucket && !inBucket.draft && inBucket.value !== undefined);
    const hasSrcAns = Boolean(inSrc && !inSrc.draft && inSrc.value !== undefined);
    if (!hasBucketAns && !hasSrcAns) continue;
    affectedAnswers += 1;
    if (hasSrcAns && q._srcVol) {
      byVol.set(q._srcVol, (byVol.get(q._srcVol) || 0) + 1);
    }
  }

  const affectedVolumes = [];
  for (const [vid, cleared] of byVol.entries()) {
    const vol = DATA?.volumes?.[vid];
    const total = (vol?.questions || []).length;
    const srcAns = state?.answersByVolume?.[vid] || {};
    const doneNow = (vol?.questions || []).filter((q) => {
      const rec = srcAns[q.id];
      return Boolean(rec && !rec.draft && rec.value !== undefined && rec.value !== null);
    }).length;
    const wasCompleted = completedSet.has(vid);
    const remainingAfter = Math.max(0, doneNow - cleared);
    affectedVolumes.push({
      volume_id: vid,
      index: vol?.index ?? 0,
      title: vol?.title || vid,
      cleared,
      total,
      remainingAfter,
      wasCompleted,
      willDowngrade: wasCompleted && (total === 0 || remainingAfter < total),
    });
  }
  affectedVolumes.sort((a, b) => a.index - b.index);

  return {
    affectedAnswers,
    affectedVolumes,
    downgradedVolumes: affectedVolumes.filter((v) => v.willDowngrade),
  };
}

/**
 * 基于本次极速/快诊同步进度与突出维度，推荐最值得紧接着补完的 1–2 卷未完成正卷。
 */
export function recommendNextVolumes(state, expressVol, DATA, scores = {}, zScores = {}, limit = 2) {
  const completed = new Set(state?.completedVolumes || []);
  const srcCounts = new Map();
  for (const q of expressVol?.questions || []) {
    if (q._srcVol) srcCounts.set(q._srcVol, (srcCounts.get(q._srcVol) || 0) + 1);
  }

  const candidates = [];
  for (const vol of Object.values(DATA?.volumes || {})) {
    if (!vol || !vol.volume_id || vol.isExpress) continue;
    if (completed.has(vol.volume_id)) continue;

    const total = (vol.questions || []).length;
    if (!total) continue;
    const ansMap = state?.answersByVolume?.[vol.volume_id] || {};
    const answered = (vol.questions || []).filter((q) => {
      const rec = ansMap[q.id];
      return Boolean(rec && !rec.draft && rec.value !== undefined && rec.value !== null);
    }).length;
    const remaining = Math.max(0, total - answered);
    if (remaining === 0) continue;

    const synced = srcCounts.get(vol.volume_id) || 0;
    // 计算该卷内突出维度的信号强度（优先 Z 尖峰，其次偏离 50 的绝对幅度）
    let peakDim = null;
    let peakSignal = 0;
    for (const d of vol.dimensions || []) {
      const s = scores?.[d];
      if (!Number.isFinite(s)) continue;
      const z = Math.abs(zScores?.[d] ?? 0);
      const sig = z * 14 + Math.abs(s - 50) * 0.6;
      if (sig > peakSignal) {
        peakSignal = sig;
        peakDim = d;
      }
    }

    // 综合排序：有来源题同步（且已答占比越高）权重最高，其次突出信号
    const progressRatio = answered / total;
    const rankScore = (synced > 0 ? 100 : 0) + synced * 14 + progressRatio * 45 + peakSignal * 0.8 - (vol.index || 0) * 0.2;

    const estMinutes = Math.max(1, Math.round((vol.estimated_minutes || 5) * (remaining / total)));
    const peakName = peakDim ? (DATA?.dimMap?.[peakDim]?.name || '') : '';
    let reason = '';
    if (synced > 0 && peakName) {
      reason = `已自动同步 ${answered}/${total} 题，且你在此卷的「${peakName}」信号突出`;
    } else if (synced > 0) {
      reason = `本次作答已同步 ${answered}/${total} 题，补完剩余 ${remaining} 题即可解锁整卷深度报告`;
    } else if (peakName) {
      reason = `「${peakName}」已露出线索，启封本卷可画出完整维度图谱`;
    } else {
      reason = vol.subtitle || '补完本卷可解锁更多跨卷洞察';
    }

    candidates.push({
      volume_id: vol.volume_id,
      index: vol.index || 0,
      title: vol.title,
      subtitle: vol.subtitle || '',
      theme_color: vol.theme_color || '#9A7B45',
      answered,
      total,
      remaining,
      estMinutes,
      synced,
      reason,
      rankScore,
    });
  }

  return candidates.sort((a, b) => b.rankScore - a.rankScore).slice(0, limit);
}

/** 情境导诊台：6 大当下真实困扰 → 2–3 卷通关路线（盘活第二辑破圈深水八卷） */
export const SCENARIO_PATHS = [
  {
    id: 'intimacy',
    title: '亲密关系里的反复内耗',
    short: '亲密内耗',
    desc: '看清依恋防线、早期退让剧本与冲突时的沟通模式。',
    volumes: ['vol7', 'vol13', 'vol15'],
    route: '#/vol/vol7',
  },
  {
    id: 'career',
    title: '职场博弈与事业方向',
    short: '职场与方向',
    desc: '拆解你的权力感度、思维棱镜与有限精力分配。',
    volumes: ['vol3', 'vol5', 'vol6'],
    route: '#/vol/vol3',
  },
  {
    id: 'stress',
    title: '情绪过载与高压刹车',
    short: '情绪与高压',
    desc: '定位耗竭退行路径、核心执念与高敏过载阈值。',
    volumes: ['vol8', 'vol12', 'vol16'],
    route: '#/vol/vol8',
  },
  {
    id: 'money',
    title: '金钱观与安全感',
    short: '金钱安全感',
    desc: '对照价值排序、自主退路与潜意识金钱脚本。',
    volumes: ['vol4', 'vol6', 'vol14'],
    warmupPackId: 'wealth',
    route: '#/vol/vol4',
  },
  {
    id: 'philosophy',
    title: '哲学与认知底色',
    short: '认知底色',
    desc: '直入第二辑：荣格八维功能栈、阵营九宫格与道德基础。',
    volumes: ['vol9', 'vol10', 'vol11'],
    warmupPackId: 'mind',
    route: '#/vol/vol9',
  },
  {
    id: 'warmup',
    title: '先用 2 分钟热身',
    short: '2 分钟快诊',
    desc: '10 题亲密微诊断零压力起步，答完自动同步至对应正卷。',
    volumes: ['vol7', 'vol13'],
    packId: 'rel',
    route: '#/express/pack/rel',
  },
];

export function getScenarioPath(id) {
  return id ? SCENARIO_PATHS.find((s) => s.id === id) || null : null;
}

export function scenarioProgress(state, scenarioId, DATA = null) {
  const sc = getScenarioPath(scenarioId);
  if (!sc) return null;
  const completedSet = new Set(state?.completedVolumes || []);
  const vols = sc.volumes.map((vid) => {
    const v = DATA?.volumes?.[vid];
    const done = completedSet.has(vid);
    const ansMap = state?.answersByVolume?.[vid] || {};
    const total = (v?.questions || []).length;
    const answered = (v?.questions || []).filter((q) => {
      const rec = ansMap[q.id];
      return Boolean(rec && !rec.draft && rec.value !== undefined && rec.value !== null);
    }).length;
    return {
      volume_id: vid,
      index: v?.index || 0,
      title: v?.title || vid,
      subtitle: v?.subtitle || '',
      theme_color: v?.theme_color || '#9A7B45',
      done,
      answered,
      total,
      remaining: Math.max(0, total - answered),
    };
  });
  const doneCount = vols.filter((v) => v.done).length;
  const nextVol = vols.find((v) => !v.done) || null;
  return {
    ...sc,
    vols,
    doneCount,
    totalCount: vols.length,
    nextVol,
    allDone: doneCount >= vols.length,
  };
}
