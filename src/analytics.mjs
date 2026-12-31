import { todayCN } from './db.mjs';

export const MEMBER_TYPE_LABELS = {
  director: '网格主任',
  manager: '网格经理',
  agent: '代理商',
  sales: '直销队员',
};

export const CYCLE_TYPE_LABELS = {
  daily: '日目标',
  '2day': '2日目标',
  '3day': '3日目标',
  weekly: '周目标',
  custom: '自定义周期',
};

export function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export function calcRate(actual, target) {
  const t = Number(target) || 0;
  const a = Number(actual) || 0;
  if (t <= 0) return a > 0 ? 100 : 0;
  return round2((a / t) * 100);
}

/**
 * Pick default active campaign if campaignId is not specified.
 */
export function resolveCampaign(db, campaignId, refDate) {
  if (campaignId) {
    return db.prepare(`SELECT * FROM campaigns WHERE id = ?`).get(Number(campaignId)) || null;
  }
  const d = refDate || todayCN();
  // Prefer active campaign covering refDate, most recent start_date first
  const covering = db.prepare(`
    SELECT * FROM campaigns
    WHERE status = 'active' AND start_date <= ? AND end_date >= ?
    ORDER BY start_date DESC, id DESC
    LIMIT 1
  `).get(d, d);
  if (covering) return covering;

  const latestActive = db.prepare(`
    SELECT * FROM campaigns
    WHERE status = 'active'
    ORDER BY end_date DESC, id DESC
    LIMIT 1
  `).get();
  if (latestActive) return latestActive;

  return db.prepare(`SELECT * FROM campaigns ORDER BY id DESC LIMIT 1`).get() || null;
}

/**
 * Build comprehensive matrix for a campaign + date (+ optional memberType filter).
 */
export function buildCampaignSnapshot(db, { campaignId, date, memberType = 'all' } = {}) {
  const reportDate = date || todayCN();
  const campaign = resolveCampaign(db, campaignId, reportDate);
  if (!campaign) {
    return {
      campaign: null,
      reportDate,
      memberType,
      businesses: [],
      members: [],
      summary: {
        totalTarget: 0,
        totalCumActual: 0,
        totalTodayActual: 0,
        overallRate: 0,
        keyTarget: 0,
        keyCumActual: 0,
        keyTodayActual: 0,
        keyRate: 0,
        assignedMemberCount: 0,
        reportedTodayCount: 0,
        unreportedTodayCount: 0,
        reportRate: 0,
      },
      businessStats: [],
      unreportedMembers: [],
    };
  }

  const typeFilterSql =
    ['agent', 'sales', 'manager'].includes(memberType) ? `AND u.member_type = ?` : '';
  const typeParams = ['agent', 'sales', 'manager'].includes(memberType) ? [memberType] : [];

  // All targets in this campaign (for filtered members)
  const targetRows = db.prepare(`
    SELECT
      t.id AS target_id,
      t.campaign_id,
      t.user_id,
      t.business_id,
      t.target_value,
      u.name AS user_name,
      u.phone AS user_phone,
      u.member_type,
      u.area,
      b.name AS business_name,
      b.unit AS business_unit,
      b.is_key AS business_is_key,
      b.sort_order AS business_sort
    FROM targets t
    JOIN users u ON u.id = t.user_id
    JOIN businesses b ON b.id = t.business_id
    WHERE t.campaign_id = ? AND u.is_active = 1 ${typeFilterSql}
    ORDER BY b.is_key DESC, b.sort_order ASC, b.id ASC, u.id ASC
  `).all(campaign.id, ...typeParams);

  // Cumulative actuals across entire campaign (within start_date..end_date)
  const cumRows = db.prepare(`
    SELECT target_id, SUM(actual_value) AS cum_actual, MAX(updated_at) AS last_updated
    FROM daily_reports
    WHERE campaign_id = ? AND report_date >= ? AND report_date <= ?
    GROUP BY target_id
  `).all(campaign.id, campaign.start_date, campaign.end_date);
  const cumMap = new Map(cumRows.map((r) => [r.target_id, r]));

  // Specific date actuals
  const dayRows = db.prepare(`
    SELECT target_id, actual_value, note, updated_at
    FROM daily_reports
    WHERE campaign_id = ? AND report_date = ?
  `).all(campaign.id, reportDate);
  const dayMap = new Map(dayRows.map((r) => [r.target_id, r]));

  const bizMap = new Map();
  const memberMap = new Map();

  for (const row of targetRows) {
    const cumInfo = cumMap.get(row.target_id);
    const dayInfo = dayMap.get(row.target_id);
    const targetVal = Number(row.target_value) || 0;
    const cumVal = Number(cumInfo?.cum_actual) || 0;
    const dayVal = Number(dayInfo?.actual_value) || 0;
    const hasDayReport = Boolean(dayInfo);

    if (!bizMap.has(row.business_id)) {
      bizMap.set(row.business_id, {
        id: row.business_id,
        name: row.business_name,
        unit: row.business_unit,
        isKey: Boolean(row.business_is_key),
        sortOrder: row.business_sort,
        totalTarget: 0,
        totalCumActual: 0,
        totalTodayActual: 0,
        agentTarget: 0,
        agentCumActual: 0,
        agentTodayActual: 0,
        salesTarget: 0,
        salesCumActual: 0,
        salesTodayActual: 0,
      });
    }
    const bz = bizMap.get(row.business_id);
    bz.totalTarget += targetVal;
    bz.totalCumActual += cumVal;
    bz.totalTodayActual += dayVal;
    if (row.member_type === 'agent') {
      bz.agentTarget += targetVal;
      bz.agentCumActual += cumVal;
      bz.agentTodayActual += dayVal;
    } else if (row.member_type === 'sales') {
      bz.salesTarget += targetVal;
      bz.salesCumActual += cumVal;
      bz.salesTodayActual += dayVal;
    }

    if (!memberMap.has(row.user_id)) {
      memberMap.set(row.user_id, {
        userId: row.user_id,
        name: row.user_name,
        phone: row.user_phone,
        memberType: row.member_type,
        memberTypeLabel: MEMBER_TYPE_LABELS[row.member_type] || row.member_type,
        area: row.area,
        items: {},
        totalTarget: 0,
        totalCumActual: 0,
        totalTodayActual: 0,
        reportedToday: false,
        lastReportTime: '',
        notes: [],
      });
    }
    const mem = memberMap.get(row.user_id);
    mem.items[row.business_id] = {
      targetId: row.target_id,
      businessId: row.business_id,
      businessName: row.business_name,
      unit: row.business_unit,
      isKey: Boolean(row.business_is_key),
      targetValue: round2(targetVal),
      cumActual: round2(cumVal),
      todayActual: round2(dayVal),
      hasDayReport,
      rate: calcRate(cumVal, targetVal),
      note: dayInfo?.note || '',
      updatedAt: dayInfo?.updated_at || cumInfo?.last_updated || '',
    };
    mem.totalTarget += targetVal;
    mem.totalCumActual += cumVal;
    mem.totalTodayActual += dayVal;
    if (hasDayReport) {
      mem.reportedToday = true;
      if (dayInfo.updated_at && dayInfo.updated_at > mem.lastReportTime) {
        mem.lastReportTime = dayInfo.updated_at;
      }
      if (dayInfo.note) {
        mem.notes.push(`${row.business_name}: ${dayInfo.note}`);
      }
    }
  }

  const businessStats = Array.from(bizMap.values())
    .sort((a, b) => Number(b.isKey) - Number(a.isKey) || a.sortOrder - b.sortOrder || a.id - b.id)
    .map((b) => ({
      ...b,
      totalTarget: round2(b.totalTarget),
      totalCumActual: round2(b.totalCumActual),
      totalTodayActual: round2(b.totalTodayActual),
      rate: calcRate(b.totalCumActual, b.totalTarget),
      agentRate: calcRate(b.agentCumActual, b.agentTarget),
      salesRate: calcRate(b.salesCumActual, b.salesTarget),
    }));

  const members = Array.from(memberMap.values()).map((m) => {
    // Weighted average completion rate across assigned targets with target > 0
    const itemList = Object.values(m.items);
    const rateItems = itemList.filter((it) => it.targetValue > 0);
    const avgRate =
      rateItems.length > 0
        ? round2(rateItems.reduce((acc, it) => acc + Math.min(it.rate, 200), 0) / rateItems.length)
        : calcRate(m.totalCumActual, m.totalTarget);
    return {
      ...m,
      totalTarget: round2(m.totalTarget),
      totalCumActual: round2(m.totalCumActual),
      totalTodayActual: round2(m.totalTodayActual),
      overallRate: calcRate(m.totalCumActual, m.totalTarget),
      avgItemRate: avgRate,
      noteSummary: m.notes.join('；'),
    };
  });

  const totalTarget = round2(businessStats.reduce((s, b) => s + b.totalTarget, 0));
  const totalCumActual = round2(businessStats.reduce((s, b) => s + b.totalCumActual, 0));
  const totalTodayActual = round2(businessStats.reduce((s, b) => s + b.totalTodayActual, 0));

  const keyBiz = businessStats.filter((b) => b.isKey);
  const keyTarget = round2(keyBiz.reduce((s, b) => s + b.totalTarget, 0));
  const keyCumActual = round2(keyBiz.reduce((s, b) => s + b.totalCumActual, 0));
  const keyTodayActual = round2(keyBiz.reduce((s, b) => s + b.totalTodayActual, 0));

  const assignedMemberCount = members.length;
  const reportedTodayCount = members.filter((m) => m.reportedToday).length;
  const unreportedMembers = members
    .filter((m) => !m.reportedToday)
    .map((m) => ({
      userId: m.userId,
      name: m.name,
      phone: m.phone,
      memberType: m.memberType,
      memberTypeLabel: m.memberTypeLabel,
      area: m.area,
    }));

  return {
    campaign: {
      ...campaign,
      cycleTypeLabel: CYCLE_TYPE_LABELS[campaign.cycle_type] || campaign.cycle_type,
    },
    reportDate,
    memberType,
    businesses: businessStats.map((b) => ({
      id: b.id,
      name: b.name,
      unit: b.unit,
      isKey: b.isKey,
    })),
    businessStats,
    members,
    unreportedMembers,
    summary: {
      totalTarget,
      totalCumActual,
      totalTodayActual,
      overallRate: calcRate(totalCumActual, totalTarget),
      keyTarget,
      keyCumActual,
      keyTodayActual,
      keyRate: calcRate(keyCumActual, keyTarget),
      assignedMemberCount,
      reportedTodayCount,
      unreportedTodayCount: unreportedMembers.length,
      reportRate: calcRate(reportedTodayCount, assignedMemberCount),
    },
  };
}

/**
 * Build leaderboard from campaign snapshot.
 * scope: 'cumulative' | 'daily'
 * businessId: 'all' | numeric id
 */
export function buildLeaderboard(
  db,
  { campaignId, date, scope = 'cumulative', businessId = 'all', memberType = 'all' } = {}
) {
  const snap = buildCampaignSnapshot(db, { campaignId, date, memberType });
  if (!snap.campaign) {
    return {
      campaign: null,
      reportDate: snap.reportDate,
      scope,
      businessId,
      memberType,
      businesses: [],
      rows: [],
    };
  }

  const isSingleBiz = businessId && businessId !== 'all';
  const bizIdNum = isSingleBiz ? Number(businessId) : null;
  const activeBiz = isSingleBiz ? snap.businesses.find((b) => b.id === bizIdNum) || null : null;

  const list = [];
  for (const m of snap.members) {
    if (isSingleBiz) {
      const it = m.items[bizIdNum];
      if (!it) continue;
      const actual = scope === 'daily' ? it.todayActual : it.cumActual;
      list.push({
        userId: m.userId,
        name: m.name,
        phone: m.phone,
        memberType: m.memberType,
        memberTypeLabel: m.memberTypeLabel,
        area: m.area,
        actual,
        cumActual: it.cumActual,
        todayActual: it.todayActual,
        target: it.targetValue,
        rate: calcRate(actual, it.targetValue),
        cumRate: it.rate,
        unit: it.unit,
        reportedToday: it.hasDayReport,
      });
    } else {
      const actual = scope === 'daily' ? m.totalTodayActual : m.totalCumActual;
      list.push({
        userId: m.userId,
        name: m.name,
        phone: m.phone,
        memberType: m.memberType,
        memberTypeLabel: m.memberTypeLabel,
        area: m.area,
        actual,
        cumActual: m.totalCumActual,
        todayActual: m.totalTodayActual,
        target: m.totalTarget,
        rate: scope === 'daily' ? calcRate(m.totalTodayActual, m.totalTarget) : m.overallRate,
        cumRate: m.overallRate,
        unit: '项',
        reportedToday: m.reportedToday,
      });
    }
  }

  // Sort: primary by actual desc for single business or daily; for overall cumulative, sort by rate desc then actual desc
  list.sort((a, b) => {
    if (!isSingleBiz && scope === 'cumulative') {
      if (b.rate !== a.rate) return b.rate - a.rate;
      if (b.actual !== a.actual) return b.actual - a.actual;
    } else {
      if (b.actual !== a.actual) return b.actual - a.actual;
      if (b.rate !== a.rate) return b.rate - a.rate;
    }
    return a.userId - b.userId;
  });

  // Assign dense competition rank (1, 2, 2, 4...)
  let prevKey = null;
  let currentRank = 0;
  const rows = list.map((row, idx) => {
    const key = !isSingleBiz && scope === 'cumulative' ? `${row.rate}|${row.actual}` : `${row.actual}|${row.rate}`;
    if (key !== prevKey) {
      currentRank = idx + 1;
      prevKey = key;
    }
    return { rank: currentRank, ...row };
  });

  return {
    campaign: snap.campaign,
    reportDate: snap.reportDate,
    scope,
    businessId: isSingleBiz ? bizIdNum : 'all',
    businessName: activeBiz ? activeBiz.name : '全部业务综合',
    memberType,
    businesses: snap.businesses,
    rows,
  };
}
