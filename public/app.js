const PAGE_TITLES = {
  report: '今日任务',
  leaderboard: '排行榜',
  dashboard: '重点业务',
  admin: '后台管理',
  profile: '账号与安装包',
};

const state = {
  user: null,
  today: '',
  campaigns: [],
  businesses: [],
  level: 'home', // 'home' | 'subpage'
  activeTab: 'report',
  adminSub: 'poster',
  homePoster: null,
  pendingPosterFile: null,
  dash: { campaignId: '', date: '', memberType: 'all', snapshot: null },
  rep: { campaignId: '', date: '', data: null },
  lb: { campaignId: '', date: '', scope: 'cumulative', businessId: 'all', memberType: 'all' },
  proxyContext: null,
  charts: { biz: null, channel: null },
};

const $ = (id) => document.getElementById(id);

function renderIcons() {
  if (window.lucide && typeof window.lucide.createIcons === 'function') {
    window.lucide.createIcons();
  }
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function toast(msg, type = 'ok') {
  const el = $('toast');
  el.textContent = msg;
  el.className = `toast ${type}`;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.add('hidden'), 2600);
}

async function api(url, options = {}) {
  const opts = { credentials: 'include', ...options };
  if (opts.body && !(opts.body instanceof FormData)) {
    opts.headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
    opts.body = JSON.stringify(opts.body);
  }
  const res = await fetch(url, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && url !== '/api/auth/login') {
      showLogin();
    }
    throw new Error(data.error || `请求失败 (${res.status})`);
  }
  return data;
}

function addDaysStr(dateStr, days) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

function memberBadge(type, label) {
  const cls = type === 'agent' ? 'badge-agent' : type === 'sales' ? 'badge-sales' : 'badge-director';
  return `<span class="badge ${cls}">${escapeHtml(label || type)}</span>`;
}

// ================= AUTH & TWO-LEVEL ROUTING =================
function showLogin() {
  state.user = null;
  $('app-shell').classList.add('hidden');
  $('login-view').classList.remove('hidden');
  renderIcons();
}

async function enterApp(user, today) {
  state.user = user;
  state.today = today || new Date().toISOString().slice(0, 10);
  $('login-view').classList.add('hidden');
  $('app-shell').classList.remove('hidden');

  // Level-1 Identity header ("渠道或直销名称")
  $('home-channel-name').textContent = user.name;
  $('home-channel-meta').innerHTML = `${memberBadge(user.memberType, user.memberTypeLabel)}${
    user.area ? `<span>${escapeHtml(user.area)}</span>` : ''
  }<span>${escapeHtml(state.today)}</span>`;

  document.querySelectorAll('.admin-only').forEach((el) => {
    el.classList.toggle('hidden', user.role !== 'admin');
  });

  state.dash.date = state.today;
  state.rep.date = state.today;
  state.lb.date = state.today;
  $('dash-date').value = state.today;
  $('rep-date').value = state.today;
  $('lb-date').value = state.today;
  $('exp-date').value = state.today;
  $('camp-start-date').value = state.today;
  $('camp-end-date').value = state.today;
  $('poster-date-input').value = state.today;

  await refreshMetaLists();
  renderProfile();
  openHome(false);
}

function openHome(pushHistory = true) {
  state.level = 'home';
  $('view-subpage').classList.add('hidden');
  $('view-home').classList.remove('hidden');
  if (pushHistory && window.location.hash) {
    history.pushState({ level: 'home' }, '', window.location.pathname);
  }
  loadHomeSummary();
  renderIcons();
  window.scrollTo(0, 0);
}

function openSubpage(tab, { adminSub, pushHistory = true } = {}) {
  if (tab === 'admin' && state.user?.role !== 'admin') return;
  state.level = 'subpage';
  state.activeTab = tab;
  if (adminSub) state.adminSub = adminSub;

  $('view-home').classList.add('hidden');
  $('view-subpage').classList.remove('hidden');

  $('subpage-nav-title').textContent = PAGE_TITLES[tab] || tab;
  document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
  $(`tab-${tab}`)?.classList.add('active');
  document.querySelectorAll('.qnav-item').forEach((b) => {
    b.classList.toggle('active', b.dataset.open === tab);
  });

  if (pushHistory) {
    history.pushState({ level: 'subpage', tab, adminSub: state.adminSub }, '', `#${tab}`);
  }

  if (tab === 'dashboard') loadDashboard();
  if (tab === 'report') loadMyReport();
  if (tab === 'leaderboard') loadLeaderboard();
  if (tab === 'admin') loadAdminSub(state.adminSub);
  if (tab === 'profile') loadAppMeta();
  renderIcons();
  window.scrollTo(0, 0);
}

// ================= LEVEL 1: HOME SUMMARY & POSTER =================
async function loadHomeSummary() {
  try {
    const data = await api(`/api/home-summary?date=${state.today}`);
    renderHome(data);
  } catch (err) {
    toast(err.message, 'err');
  }
}

function renderPromoBanner(elId, textId, banner) {
  const box = $(elId);
  const txt = $(textId);
  if (!box || !txt) return;
  if (banner && banner.text) {
    txt.textContent = banner.text;
    box.classList.remove('hidden');
  } else {
    box.classList.add('hidden');
  }
}

function renderHome(data) {
  renderPromoBanner('home-promo-banner', 'home-promo-banner-text', data.banner);
  state.homePoster = data.poster || null;
  if (data.poster) {
    $('poster-empty').classList.add('hidden');
    $('poster-filled').classList.remove('hidden');
    $('home-poster-img').src = data.poster.url;
    $('home-poster-date').textContent = data.poster.isExactToday
      ? `今日 · ${data.poster.posterDate}`
      : `最近 · ${data.poster.posterDate}`;
    $('home-poster-title').textContent = data.poster.title || '网格当日图片';
  } else {
    $('poster-filled').classList.add('hidden');
    $('poster-empty').classList.remove('hidden');
    $('poster-empty-desc').textContent =
      state.user?.role === 'admin'
        ? '点击下方按钮上传今日海报、战报或政策通知图'
        : '管理员暂未上传今日图片';
  }

  // Update live hints on the 3 core tiles
  const th = data.taskHint || {};
  if (state.user?.role === 'admin') {
    const unrep = data.keyBizHint?.unreportedTodayCount ?? 0;
    $('hint-task').textContent = unrep > 0 ? `今日待报 ${unrep} 人` : '今日全员已报';
  } else if (th.totalTargets > 0) {
    $('hint-task').textContent =
      th.pendingCount > 0 ? `今日待完成 ${th.pendingCount} 项` : `今日 ${th.totalTargets} 项已全完成`;
  } else {
    $('hint-task').textContent = '查看分配目标';
  }

  const rh = data.rankHint || {};
  if (rh.myRank) {
    $('hint-rank').textContent = `第 ${rh.myRank} 名 · 共${rh.totalRanked}人`;
  } else if (rh.topName) {
    $('hint-rank').textContent = `榜首：${rh.topName}`;
  } else {
    $('hint-rank').textContent = '查看实时排名';
  }

  const kh = data.keyBizHint || {};
  $('hint-keybiz').textContent = `重点达成 ${kh.keyRate ?? 0}%`;

  renderIcons();
}

function openPosterLightbox() {
  if (!state.homePoster) return;
  $('lightbox-img').src = state.homePoster.url;
  $('lightbox-caption').textContent = `${state.homePoster.posterDate}${
    state.homePoster.title ? ` · ${state.homePoster.title}` : ''
  }`;
  $('poster-lightbox').classList.remove('hidden');
  renderIcons();
}

// ================= META LISTS =================
async function refreshMetaLists() {
  const [cRes, bRes] = await Promise.all([api('/api/campaigns'), api('/api/businesses')]);
  state.campaigns = cRes.campaigns || [];
  state.businesses = bRes.businesses || [];

  const campOptions =
    state.campaigns.length > 0
      ? state.campaigns
          .map(
            (c) =>
              `<option value="${c.id}">${escapeHtml(c.name)} [${escapeHtml(c.cycleTypeLabel)}${c.status === 'archived' ? '·已归档' : ''}]</option>`
          )
          .join('')
      : '<option value="">暂无目标周期</option>';

  ['dash-campaign', 'rep-campaign', 'lb-campaign', 'admin-target-campaign', 'exp-campaign'].forEach((id) => {
    const el = $(id);
    if (!el) return;
    const prev = el.value;
    el.innerHTML = campOptions;
    if (prev && state.campaigns.some((c) => String(c.id) === String(prev))) {
      el.value = prev;
    } else if (state.campaigns.length > 0) {
      el.value = String(state.campaigns[0].id);
    }
  });

  const cloneSel = $('camp-clone-from');
  if (cloneSel) {
    cloneSel.innerHTML =
      '<option value="">不复用，稍后导入或手填</option>' +
      state.campaigns.map((c) => `<option value="${c.id}">复制：${escapeHtml(c.name)}</option>`).join('');
  }

  const lbBiz = $('lb-business');
  if (lbBiz) {
    const prev = lbBiz.value;
    lbBiz.innerHTML =
      '<option value="all">全部业务综合</option>' +
      state.businesses
        .map((b) => `<option value="${b.id}">${b.isKey ? '[重点] ' : ''}${escapeHtml(b.name)} (${escapeHtml(b.unit)})</option>`)
        .join('');
    if (prev) lbBiz.value = prev;
  }
}

// ================= SUBPAGE: 重点业务 (DASHBOARD) =================
async function loadDashboard() {
  const campaignId = $('dash-campaign').value;
  const date = $('dash-date').value || state.today;
  const memberType = state.dash.memberType;
  const params = new URLSearchParams({ date, memberType });
  if (campaignId) params.set('campaignId', campaignId);

  try {
    const data = await api(`/api/dashboard?${params}`);
    state.dash.snapshot = data;
    renderDashboard(data);
  } catch (err) {
    toast(err.message, 'err');
  }
}

function renderDashboardCharts(businessStats) {
  if (!window.echarts) return;
  const bizEl = $('chart-biz-compare');
  const chEl = $('chart-channel-compare');
  if (!bizEl || !chEl) return;

  if (!state.charts.biz) state.charts.biz = window.echarts.init(bizEl);
  if (!state.charts.channel) state.charts.channel = window.echarts.init(chEl);

  const names = businessStats.map((b) => b.name);

  state.charts.biz.setOption({
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      backgroundColor: 'rgba(12, 18, 26, 0.92)',
      borderColor: 'rgba(255, 255, 255, 0.18)',
      borderWidth: 1,
      textStyle: { color: '#f8fafc', fontSize: 12 },
    },
    legend: {
      top: 0,
      left: 0,
      icon: 'roundRect',
      itemWidth: 10,
      itemHeight: 10,
      textStyle: { color: 'rgba(241, 245, 249, 0.80)', fontSize: 12 },
    },
    grid: { top: 34, left: 36, right: 12, bottom: 26 },
    xAxis: {
      type: 'category',
      data: names,
      axisLine: { lineStyle: { color: 'rgba(255, 255, 255, 0.14)' } },
      axisTick: { show: false },
      axisLabel: { color: 'rgba(241, 245, 249, 0.80)', fontSize: 12, interval: 0 },
    },
    yAxis: {
      type: 'value',
      splitLine: { lineStyle: { color: 'rgba(255, 255, 255, 0.08)', type: 'dashed' } },
      axisLabel: { color: 'rgba(226, 232, 240, 0.62)', fontSize: 11 },
    },
    series: [
      {
        name: '周期目标',
        type: 'bar',
        barMaxWidth: 18,
        itemStyle: { color: 'rgba(255, 255, 255, 0.18)', borderRadius: [5, 5, 0, 0] },
        data: businessStats.map((b) => b.totalTarget),
      },
      {
        name: '累计完成',
        type: 'bar',
        barMaxWidth: 18,
        itemStyle: { color: '#38bdf8', borderRadius: [5, 5, 0, 0] },
        data: businessStats.map((b) => b.totalCumActual),
      },
      {
        name: '今日新增',
        type: 'bar',
        barMaxWidth: 14,
        itemStyle: { color: '#34d399', borderRadius: [5, 5, 0, 0] },
        data: businessStats.map((b) => b.totalTodayActual),
      },
    ],
  });

  state.charts.channel.setOption({
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      backgroundColor: 'rgba(12, 18, 26, 0.92)',
      borderColor: 'rgba(255, 255, 255, 0.18)',
      borderWidth: 1,
      textStyle: { color: '#f8fafc', fontSize: 12 },
      valueFormatter: (v) => `${v}%`,
    },
    legend: {
      top: 0,
      left: 0,
      icon: 'roundRect',
      itemWidth: 10,
      itemHeight: 10,
      textStyle: { color: 'rgba(241, 245, 249, 0.80)', fontSize: 12 },
    },
    grid: { top: 34, left: 42, right: 12, bottom: 26 },
    xAxis: {
      type: 'category',
      data: names,
      axisLine: { lineStyle: { color: 'rgba(255, 255, 255, 0.14)' } },
      axisTick: { show: false },
      axisLabel: { color: 'rgba(241, 245, 249, 0.80)', fontSize: 12, interval: 0 },
    },
    yAxis: {
      type: 'value',
      max: (val) => Math.max(100, Math.ceil(val.max / 20) * 20),
      splitLine: { lineStyle: { color: 'rgba(255, 255, 255, 0.08)', type: 'dashed' } },
      axisLabel: { color: 'rgba(226, 232, 240, 0.62)', fontSize: 11, formatter: '{value}%' },
    },
    series: [
      {
        name: '代理商',
        type: 'bar',
        barMaxWidth: 18,
        itemStyle: { color: '#60a5fa', borderRadius: [5, 5, 0, 0] },
        data: businessStats.map((b) => b.agentRate),
      },
      {
        name: '直销队员',
        type: 'bar',
        barMaxWidth: 18,
        itemStyle: { color: '#2dd4bf', borderRadius: [5, 5, 0, 0] },
        data: businessStats.map((b) => b.salesRate),
      },
    ],
  });

  requestAnimationFrame(() => {
    state.charts.biz?.resize();
    state.charts.channel?.resize();
  });
}

function renderDashboard(data) {
  if (!data.campaign) {
    $('dash-empty').classList.remove('hidden');
    $('dash-body').classList.add('hidden');
    $('dash-cycle-badge').textContent = '未配置周期';
    $('dash-hero-title').textContent = '重点业务看板';
    renderIcons();
    return;
  }
  $('dash-empty').classList.add('hidden');
  $('dash-body').classList.remove('hidden');

  const s = data.summary;
  $('dash-cycle-badge').textContent = `${data.campaign.cycleTypeLabel} · ${data.campaign.start_date} 至 ${data.campaign.end_date}`;
  $('dash-hero-title').textContent = data.campaign.name;
  $('dash-hero-sub').textContent = data.campaign.remark || `统计日期 ${data.reportDate}`;
  $('dash-biz-count').textContent = `共 ${data.businessStats.length} 项指标，重点业务置顶`;

  $('dash-kpis').innerHTML = `
    <div class="metric-cell">
      <div class="metric-label">重点业务综合达成率</div>
      <div class="metric-val is-accent">${s.keyRate}%</div>
      <div class="metric-sub">累计 <strong>${s.keyCumActual}</strong> / 目标 ${s.keyTarget}</div>
    </div>
    <div class="metric-cell">
      <div class="metric-label">当日新增总完成 (${data.reportDate.slice(5)})</div>
      <div class="metric-val is-success">+${s.totalTodayActual}</div>
      <div class="metric-sub">其中重点业务 <strong>+${s.keyTodayActual}</strong></div>
    </div>
    <div class="metric-cell">
      <div class="metric-label">当日人员填报率</div>
      <div class="metric-val">${s.reportedTodayCount}<span style="font-size:16px;color:var(--ink-muted);font-weight:500;"> / ${s.assignedMemberCount}</span></div>
      <div class="metric-sub">已报 <strong>${s.reportRate}%</strong>${s.unreportedTodayCount > 0 ? ` · 待报 ${s.unreportedTodayCount} 人` : ' · 全员已报'}</div>
    </div>
    <div class="metric-cell">
      <div class="metric-label">全业务累计达成率</div>
      <div class="metric-val">${s.overallRate}%</div>
      <div class="metric-sub">累计 <strong>${s.totalCumActual}</strong> / 总目标 ${s.totalTarget}</div>
    </div>
  `;

  $('dash-biz-grid').innerHTML =
    data.businessStats.length > 0
      ? data.businessStats
          .map((b) => {
            const pct = Math.min(b.rate, 100);
            const done = b.rate >= 100;
            return `
              <div class="biz-item">
                <div class="biz-top">
                  <div class="biz-name">
                    ${escapeHtml(b.name)}
                    ${b.isKey ? '<span class="badge badge-key">重点</span>' : ''}
                  </div>
                  <div class="biz-rate ${done ? 'done' : ''}">${b.rate}%</div>
                </div>
                <div class="biz-nums">
                  <span>累计 <strong>${b.totalCumActual}</strong> / ${b.totalTarget} ${escapeHtml(b.unit)}</span>
                  <span class="delta-text">当日 +${b.totalTodayActual}</span>
                </div>
                <div class="progress-track">
                  <div class="progress-fill ${done ? 'done' : ''}" style="width:${pct}%"></div>
                </div>
                <div class="biz-channels">
                  <span>代理商 <strong>${b.agentCumActual}/${b.agentTarget}</strong> (${b.agentRate}%)</span>
                  <span>直销队 <strong>${b.salesCumActual}/${b.salesTarget}</strong> (${b.salesRate}%)</span>
                </div>
              </div>
            `;
          })
          .join('')
      : '<div style="padding:20px;" class="muted">当前周期暂未导入业务目标。</div>';

  renderDashboardCharts(data.businessStats || []);

  const unrep = data.unreportedMembers || [];
  $('dash-unreported-count').textContent = `${unrep.length} 人`;
  $('dash-unreported-card').classList.toggle('alert-surface', unrep.length > 0);
  $('dash-unreported-list').innerHTML =
    unrep.length === 0
      ? '<span class="badge badge-ok">当日全员已完成填报</span>'
      : unrep
          .map((m) => `<span class="chip">${escapeHtml(m.name)} (${escapeHtml(m.memberTypeLabel)})</span>`)
          .join('');

  $('dash-detail-sub').textContent = `日期 ${data.reportDate} · 共 ${data.members.length} 人`;
  const isAdmin = state.user?.role === 'admin';
  const thead = `
    <thead><tr>
      <th>人员</th><th>类型</th>
      ${data.businesses.map((b) => `<th class="num">${escapeHtml(b.name)}<br><small style="font-weight:500">当日 / 累计</small></th>`).join('')}
      <th class="num">当日合计</th>
      <th class="num">总达成率</th>
      <th>状态</th>
      ${isAdmin ? '<th>操作</th>' : ''}
    </tr></thead>
  `;
  const tbody = data.members
    .map((m) => {
      const bizCols = data.businesses
        .map((b) => {
          const it = m.items[b.id];
          if (!it) return '<td class="num muted">-</td>';
          return `<td class="num"><strong class="delta-text">+${it.todayActual}</strong> <span class="muted">/ ${it.cumActual}</span></td>`;
        })
        .join('');
      return `
        <tr>
          <td><strong>${escapeHtml(m.name)}</strong><div class="muted">${escapeHtml(m.area || m.phone)}</div></td>
          <td>${memberBadge(m.memberType, m.memberTypeLabel)}</td>
          ${bizCols}
          <td class="num"><strong>+${m.totalTodayActual}</strong></td>
          <td class="num"><strong>${m.overallRate}%</strong></td>
          <td>${m.reportedToday ? '<span class="badge badge-ok">已报</span>' : '<span class="badge badge-danger">未报</span>'}</td>
          ${isAdmin ? `<td><button class="btn btn-outline btn-sm proxy-edit-btn" type="button" data-uid="${m.userId}">代填</button></td>` : ''}
        </tr>
      `;
    })
    .join('');
  $('dash-detail-table').innerHTML = thead + `<tbody>${tbody}</tbody>`;

  document.querySelectorAll('.proxy-edit-btn').forEach((btn) => {
    btn.addEventListener('click', () => openProxyModal(Number(btn.dataset.uid)));
  });

  renderIcons();
}

function openProxyModal(userId) {
  const snap = state.dash.snapshot;
  if (!snap) return;
  const mem = snap.members.find((m) => m.userId === userId);
  if (!mem) return;
  state.proxyContext = { campaignId: snap.campaign.id, userId, reportDate: snap.reportDate };
  $('proxy-modal-title').textContent = `代填：${mem.name} (${snap.reportDate})`;
  $('proxy-modal-body').innerHTML = snap.businesses
    .filter((b) => mem.items[b.id])
    .map((b) => {
      const it = mem.items[b.id];
      return `
        <label class="field">
          <span>${escapeHtml(b.name)}（周期目标 ${it.targetValue}，累计 ${it.cumActual}）</span>
          <input type="number" min="0" step="1" class="proxy-val-input" data-bid="${b.id}" value="${it.todayActual}" />
        </label>
      `;
    })
    .join('');
  $('proxy-modal').classList.remove('hidden');
}

// ================= SUBPAGE: 今日任务 (DAILY REPORT) =================
async function loadMyReport() {
  const campaignId = $('rep-campaign').value;
  const date = $('rep-date').value || state.today;
  const params = new URLSearchParams({ date });
  if (campaignId) params.set('campaignId', campaignId);

  try {
    const reqs = [api(`/api/my/targets?${params}`)];
    if (state.user?.role === 'admin') {
      reqs.push(api('/api/businesses'));
    }
    const [data, bizRes] = await Promise.all(reqs);
    if (bizRes?.businesses) {
      state.businesses = bizRes.businesses;
    }
    state.rep.data = data;
    renderMyReport(data);
  } catch (err) {
    toast(err.message, 'err');
  }
}

function renderMyReport(data) {
  renderPromoBanner('rep-promo-banner', 'rep-promo-banner-text', data.banner);
  const banner = $('rep-range-banner');
  const pill = $('rep-progress-pill');
  const repList = $('rep-list');
  const isAdmin = state.user?.role === 'admin';
  if (!data.campaign) {
    repList.className = 'task-checklist';
    repList.innerHTML = '<div class="empty-state surface"><div class="empty-icon"><i data-lucide="clipboard-x"></i></div><p class="empty-title">暂无进行中的目标任务</p></div>';
    $('rep-save-bar').classList.add('hidden');
    pill.classList.add('hidden');
    $('rep-history-table').innerHTML = '';
    renderIcons();
    return;
  }

  if (!data.inRange) {
    banner.className = 'notice-strip warn';
    banner.innerHTML = `当前日期 <strong>${data.reportDate}</strong> 不在「${escapeHtml(data.campaign.name)}」（${data.campaign.startDate} ~ ${data.campaign.endDate}）范围内，无法在 ${data.reportDate} 打卡。<button type="button" class="btn btn-outline btn-sm" id="rep-jump-range-btn" style="margin-left:8px;height:26px;padding:0 10px;">切换到 ${data.campaign.endDate} 打卡</button>`;
    $('rep-jump-range-btn')?.addEventListener('click', () => {
      $('rep-date').value = data.campaign.endDate;
      loadMyReport();
    });
  } else {
    banner.className = 'notice-strip';
    banner.innerHTML = isAdmin && (!data.items || data.items.length === 0)
      ? `<strong>${escapeHtml(data.campaign.name)}</strong>（管理员视图）：可直接在下方各任务框内填写说明内容，保存后所有成员在「今日任务」可见。`
      : `<strong>${escapeHtml(data.campaign.name)}</strong>（${data.campaign.startDate} ~ ${data.campaign.endDate}）：完成哪项直接点击右侧「完成」按钮，再次点击可撤销。`;
  }

  $('rep-save-bar').classList.add('hidden');

  if (!data.items || data.items.length === 0) {
    pill.classList.add('hidden');
    if (isAdmin && state.businesses.length > 0) {
      repList.className = 'report-grid';
      repList.innerHTML = state.businesses
        .map(
          (b) => `
            <div class="rep-card" data-bid="${b.id}">
              <div class="rep-head">
                <div class="biz-name">
                  ${escapeHtml(b.name)}
                  ${b.isKey ? '<span class="badge badge-key">重点</span>' : ''}
                  <span class="muted">(${escapeHtml(b.unit)})</span>
                </div>
                <span class="badge badge-director">管理员可编辑</span>
              </div>
              <input type="text" class="rep-note admin-task-note-input" data-bid="${b.id}" maxlength="200" placeholder="管理员可在此填写该任务说明内容" value="${escapeHtml(b.adminNote || '')}" />
            </div>
          `
        )
        .join('') +
        `<div class="report-submit-bar" style="grid-column:1/-1;margin-top:4px;margin-bottom:0;">
          <button id="rep-admin-notes-save-btn" class="btn btn-primary btn-lg btn-block" type="button">
            <i data-lucide="save"></i>
            <span>保存各项任务说明</span>
          </button>
        </div>`;
      $('rep-admin-notes-save-btn')?.addEventListener('click', saveAdminTaskNotes);
    } else {
      repList.className = 'task-checklist';
      repList.innerHTML = `
        <div class="empty-state surface">
          <div class="empty-icon"><i data-lucide="clipboard-check"></i></div>
          <p class="empty-title">当前账号在本周期无个人目标</p>
          <p class="muted">${
            isAdmin
              ? '请先在「后台管理 → 重点业务配置」添加业务指标。'
              : state.user?.memberType === 'manager'
                ? '网格经理账号默认不分配个人任务，可前往「重点业务」或「排行榜」查看全网格进度。'
                : '请联系网格主任导入你的目标值。'
          }</p>
        </div>
      `;
    }
  } else {
    repList.className = 'task-checklist';

    // One row per assigned business target (no unit splitting); tapping 完成 marks the full target done
    const checklistRows = data.items.map((it) => {
      const targetVal = Number(it.targetValue) || 0;
      const todayVal = it.hasDayReport ? Number(it.todayActual) || 0 : 0;
      const cumVal = Number(it.cumActual) || 0;
      const prevVal = Math.max(0, Math.round((cumVal - todayVal) * 100) / 100);
      const isPrevDone = prevVal >= targetVal && targetVal > 0;
      const isTodayDone = !isPrevDone && cumVal >= targetVal && targetVal > 0;
      const remainVal = Math.max(0, Math.round((targetVal - prevVal) * 100) / 100);
      return {
        targetId: it.targetId,
        businessId: it.businessId,
        label: `${it.businessName}${targetVal}${it.unit}`,
        adminNote: it.adminNote || '',
        completeVal: remainVal || targetVal,
        isPrevDone,
        isDone: isTodayDone,
      };
    });

    const totalSlots = checklistRows.length;
    const doneSlots = checklistRows.filter((r) => r.isDone || r.isPrevDone).length;
    pill.classList.remove('hidden');
    pill.textContent = `已完成 ${doneSlots} / ${totalSlots} 项`;

    repList.innerHTML = checklistRows
      .map((row) => {
        const completed = row.isDone || row.isPrevDone;
        const btnDisabled = row.isPrevDone;
        const btnText = row.isPrevDone ? '往日完成' : row.isDone ? '已完成' : '完成';
        const btnClass = row.isPrevDone
          ? 'task-done-btn is-prev-done'
          : row.isDone
            ? `task-done-btn is-done${!data.inRange ? ' is-out-of-range' : ''}`
            : `task-done-btn${!data.inRange ? ' is-out-of-range' : ''}`;
        return `
          <div class="task-check-row ${completed ? 'is-done' : ''}" data-tid="${row.targetId}">
            <div class="task-check-box">
              <div class="task-check-main">
                <span class="task-check-title">${escapeHtml(row.label)}</span>
              </div>
              ${row.adminNote ? `<div class="task-check-note">${escapeHtml(row.adminNote)}</div>` : ''}
            </div>
            <button
              type="button"
              class="${btnClass}"
              data-tid="${row.targetId}"
              data-complete-val="${row.completeVal}"
              data-done="${row.isDone ? '1' : '0'}"
              data-label="${escapeHtml(row.label)}"
              ${btnDisabled ? 'disabled' : ''}
            >
              ${completed ? '<i data-lucide="check"></i>' : ''}
              <span>${btnText}</span>
            </button>
          </div>
        `;
      })
      .join('');

    repList.querySelectorAll('.task-done-btn:not(:disabled)').forEach((btn) => {
      btn.addEventListener('click', () => toggleChecklistItem(btn));
    });
  }

  const hist = data.recentHistory || [];
  if (hist.length === 0) {
    $('rep-history-table').innerHTML = '<tbody><tr><td class="muted" style="text-align:center;padding:18px;">暂无完成记录</td></tr></tbody>';
  } else {
    $('rep-history-table').innerHTML =
      '<thead><tr><th>日期</th><th>业务</th><th class="num">当日完成</th><th>打卡时间</th></tr></thead><tbody>' +
      hist
        .map(
          (h) => `
          <tr>
            <td class="num" style="text-align:left">${escapeHtml(h.report_date)}</td>
            <td><strong>${escapeHtml(h.business_name)}</strong></td>
            <td class="num"><strong class="delta-text">+${h.actual_value}</strong> ${escapeHtml(h.unit)}</td>
            <td class="muted num" style="text-align:left">${escapeHtml((h.updated_at || '').replace('T', ' ').slice(5, 16))}</td>
          </tr>
        `
        )
        .join('') +
      '</tbody>';
  }
  renderIcons();
}

const _inFlightTargets = new Set();

async function toggleChecklistItem(btn) {
  const data = state.rep.data;
  if (!data?.campaign) return;
  if (!data.inRange) {
    toast(`今日（${data.reportDate}）不在「${data.campaign.name}」周期内，请先发布今日目标或切换日期至 ${data.campaign.endDate}`, 'err');
    return;
  }
  const targetId = Number(btn.dataset.tid);
  if (_inFlightTargets.has(targetId)) return;

  const isDone = btn.dataset.done === '1';
  const completeVal = Number(btn.dataset.completeVal) || 1;
  const label = btn.dataset.label || '';
  const nextVal = isDone ? 0 : completeVal;

  _inFlightTargets.add(targetId);
  document.querySelectorAll(`.task-done-btn[data-tid="${targetId}"]`).forEach((b) => {
    b.disabled = true;
  });

  try {
    await api('/api/my/reports', {
      method: 'POST',
      body: {
        campaignId: data.campaign.id,
        reportDate: data.reportDate,
        items: [{ targetId, actualValue: nextVal, note: '', clearIfZero: true }],
      },
    });
    toast(isDone ? `已撤销：${label}` : `已完成：${label}`);
    await loadMyReport();
  } catch (err) {
    toast(err.message, 'err');
    await loadMyReport();
  } finally {
    _inFlightTargets.delete(targetId);
  }
}

async function saveAdminTaskNotes() {
  const inputs = [...document.querySelectorAll('.admin-task-note-input')];
  if (inputs.length === 0) return;
  const btn = $('rep-admin-notes-save-btn');
  if (btn) btn.disabled = true;
  try {
    await Promise.all(
      inputs.map((inp) =>
        api(`/api/businesses/${inp.dataset.bid}`, {
          method: 'PATCH',
          body: { adminNote: inp.value },
        })
      )
    );
    toast('各项任务说明已保存');
    await refreshMetaLists();
  } catch (err) {
    toast(err.message, 'err');
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function saveMyReport() {
  const data = state.rep.data;
  if (!data?.campaign) return;
  const items = [];
  document.querySelectorAll('.rep-card').forEach((card) => {
    const input = card.querySelector('.rep-input');
    if (!input) return;
    const val = input.value;
    if (val !== '') {
      items.push({ targetId: Number(card.dataset.tid), actualValue: Number(val), note: '' });
    }
  });
  if (items.length === 0) {
    return toast('请至少填写一项业务当日完成数', 'err');
  }
  const btn = $('rep-save-btn');
  btn.disabled = true;
  try {
    await api('/api/my/reports', {
      method: 'POST',
      body: { campaignId: data.campaign.id, reportDate: data.reportDate, items },
    });
    toast(`已保存 ${items.length} 项今日完成值`);
    await loadMyReport();
  } catch (err) {
    toast(err.message, 'err');
  } finally {
    btn.disabled = false;
  }
}

// ================= SUBPAGE: 排行榜 (LEADERBOARD) =================
async function loadLeaderboard() {
  const campaignId = $('lb-campaign').value;
  const date = $('lb-date').value || state.today;
  const businessId = $('lb-business').value || 'all';
  const params = new URLSearchParams({
    date,
    scope: state.lb.scope,
    businessId,
    memberType: state.lb.memberType,
  });
  if (campaignId) params.set('campaignId', campaignId);

  try {
    const data = await api(`/api/leaderboard?${params}`);
    renderLeaderboard(data);
  } catch (err) {
    toast(err.message, 'err');
  }
}

function renderLeaderboard(data) {
  const rows = data.rows || [];
  const scopeLabel = data.scope === 'daily' ? `当日完成 (${data.reportDate})` : '周期累计';
  $('lb-title').textContent = `${data.businessName || '综合'} · ${scopeLabel}榜`;
  $('lb-sub').textContent = `${data.campaign ? data.campaign.name : ''} · 共 ${rows.length} 人参与排名`;

  if (rows.length >= 3) {
    const podiumOrder = [
      { r: rows[1], label: '第 2 名', cls: 'rank-2' },
      { r: rows[0], label: '第 1 名', cls: 'rank-1' },
      { r: rows[2], label: '第 3 名', cls: 'rank-3' },
    ];
    $('lb-podium').classList.remove('hidden');
    $('lb-podium').innerHTML = podiumOrder
      .map(
        ({ r, label, cls }) => `
        <div class="podium-item ${cls}">
          <div class="podium-rank-tag">${label}</div>
          <div class="podium-avatar">${escapeHtml(r.name.slice(0, 1))}</div>
          <div class="podium-name" title="${escapeHtml(r.name)}">${escapeHtml(r.name)}</div>
          <div class="podium-val">${r.actual}</div>
          <div class="podium-sub">目标 ${r.target} · <strong>${r.rate}%</strong></div>
        </div>
      `
      )
      .join('');
  } else {
    $('lb-podium').classList.add('hidden');
  }

  if (rows.length === 0) {
    $('lb-list').innerHTML = '<div style="padding:24px;text-align:center;" class="muted">暂无排行数据</div>';
    return;
  }

  $('lb-list').innerHTML = rows
    .map((r) => {
      const isMe = state.user && r.userId === state.user.id;
      const topCls = r.rank === 1 ? 'top1' : r.rank === 2 ? 'top2' : r.rank === 3 ? 'top3' : '';
      const pct = Math.min(r.rate, 100);
      return `
        <div class="rank-row ${isMe ? 'is-me' : ''}">
          <div class="rank-num ${topCls}">${r.rank}</div>
          <div class="rank-info">
            <div class="rank-name">
              ${escapeHtml(r.name)}
              ${isMe ? '<span class="badge badge-key">我</span>' : ''}
              ${memberBadge(r.memberType, r.memberTypeLabel)}
              ${r.area ? `<span class="muted">${escapeHtml(r.area)}</span>` : ''}
            </div>
            <div class="progress-track" style="margin-top:6px;">
              <div class="progress-fill ${r.rate >= 100 ? 'done' : ''}" style="width:${pct}%"></div>
            </div>
          </div>
          <div class="rank-metrics">
            <div class="rank-score">${r.actual} <small style="font-size:11px;font-weight:500;color:var(--ink-muted)">/ ${r.target}</small></div>
            <div class="muted">${r.rate}% · 今日 +${r.todayActual}</div>
          </div>
        </div>
      `;
    })
    .join('');
}

// ================= SUBPAGE: 后台管理 (ADMIN) =================
function loadAdminSub(sub) {
  state.adminSub = sub;
  document.querySelectorAll('#admin-subtabs .subtab').forEach((b) => {
    b.classList.toggle('active', b.dataset.sub === sub);
  });
  document.querySelectorAll('.admin-subpanel').forEach((p) => p.classList.remove('active'));
  $(`admin-sub-${sub}`)?.classList.add('active');

  if (sub === 'poster') {
    loadPosterHistory();
    loadBannerAdmin();
  } else if (sub === 'campaigns') {
    renderCampaignsTable();
    loadTargetMatrix();
  } else if (sub === 'users') {
    loadUsersTable();
  } else if (sub === 'businesses') {
    loadBizTable();
  }
  renderIcons();
}

async function loadBannerAdmin() {
  try {
    const res = await api('/api/banner');
    const b = res.banner || {};
    if ($('banner-text-input')) $('banner-text-input').value = b.text || '';
    if ($('banner-date-input')) $('banner-date-input').value = b.activeDate || '';
  } catch (_) {}
}

async function loadPosterHistory() {
  try {
    const res = await api('/api/posters');
    const list = res.posters || [];
    if (list.length === 0) {
      $('poster-history-grid').innerHTML = '<div class="muted">暂无已上传的图片记录。</div>';
      return;
    }
    $('poster-history-grid').innerHTML = list
      .map(
        (p) => `
        <div class="poster-hist-item">
          <img class="poster-hist-thumb" src="${escapeHtml(p.url)}" alt="${escapeHtml(p.title || p.posterDate)}" />
          <div class="poster-hist-body">
            <div style="min-width:0;">
              <div style="font-weight:700;font-size:13px;" class="num">${escapeHtml(p.posterDate)}</div>
              <div class="muted" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(p.title || '无标题')}</div>
            </div>
            <button type="button" class="btn btn-danger-outline btn-sm poster-del-btn" data-id="${p.id}">删除</button>
          </div>
        </div>
      `
      )
      .join('');

    document.querySelectorAll('.poster-del-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!confirm('确认删除这张首页图片吗？')) return;
        await api(`/api/posters/${btn.dataset.id}`, { method: 'DELETE' });
        toast('已删除图片');
        loadPosterHistory();
      });
    });
  } catch (err) {
    toast(err.message, 'err');
  }
}

function setPendingPosterFile(file) {
  if (!file) return;
  state.pendingPosterFile = file;
  $('poster-file-label').textContent = `已选择：${file.name} (${(file.size / 1024).toFixed(0)} KB)`;
  const reader = new FileReader();
  reader.onload = () => {
    $('poster-preview-img').src = reader.result;
    $('poster-preview-wrap').classList.remove('hidden');
  };
  reader.readAsDataURL(file);
}

function syncCampaignEndDate() {
  const type = $('camp-cycle-type').value;
  const start = $('camp-start-date').value || state.today;
  const spans = { daily: 0, '2day': 1, '3day': 2, weekly: 6 };
  if (type in spans) {
    const end = addDaysStr(start, spans[type]);
    $('camp-end-date').value = end;
    const labels = { daily: '日目标', '2day': '2日目标', '3day': '3日目标', weekly: '周目标' };
    if (!$('camp-name').dataset.edited) {
      $('camp-name').value =
        start === end ? `${start.slice(5)} ${labels[type]}` : `${start.slice(5)}~${end.slice(5)} ${labels[type]}`;
    }
  }
}

async function renderCampaignsTable() {
  await refreshMetaLists();
  const rows = state.campaigns;
  $('campaigns-table').innerHTML =
    '<thead><tr><th>周期名称</th><th>类型</th><th>起止日期</th><th class="num">涉及人数</th><th>状态</th><th>操作</th></tr></thead><tbody>' +
    rows
      .map(
        (c) => `
      <tr>
        <td><strong>${escapeHtml(c.name)}</strong><div class="muted">${escapeHtml(c.remark)}</div></td>
        <td><span class="badge badge-agent">${escapeHtml(c.cycleTypeLabel)}</span></td>
        <td class="num" style="text-align:left">${c.startDate} ~ ${c.endDate}</td>
        <td class="num">${c.memberCount} 人</td>
        <td>${c.status === 'active' ? '<span class="badge badge-ok">进行中</span>' : '<span class="badge">已归档</span>'}</td>
        <td style="display:flex;gap:6px;">
          <button class="btn btn-outline btn-sm camp-toggle-btn" type="button" data-id="${c.id}" data-status="${c.status}">
            ${c.status === 'active' ? '归档' : '启用'}
          </button>
          <button class="btn btn-danger-outline btn-sm camp-del-btn" type="button" data-id="${c.id}">删除</button>
        </td>
      </tr>
    `
      )
      .join('') +
    '</tbody>';

  document.querySelectorAll('.camp-toggle-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const next = btn.dataset.status === 'active' ? 'archived' : 'active';
      await api(`/api/campaigns/${btn.dataset.id}`, { method: 'PATCH', body: { status: next } });
      toast(next === 'archived' ? '已归档' : '已重新启用');
      renderCampaignsTable();
    });
  });
  document.querySelectorAll('.camp-del-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('删除周期将同时删除该周期的目标与填报记录，确定删除吗？')) return;
      await api(`/api/campaigns/${btn.dataset.id}`, { method: 'DELETE' });
      toast('已删除目标周期');
      renderCampaignsTable();
      loadTargetMatrix();
    });
  });
}

async function loadTargetMatrix() {
  const cid = $('admin-target-campaign').value;
  if (!cid) {
    $('target-matrix-table').innerHTML = '<tbody><tr><td class="muted" style="padding:18px;text-align:center;">请先创建一个目标周期</td></tr></tbody>';
    return;
  }
  try {
    const data = await api(`/api/campaigns/${cid}/targets`);
    const thead =
      '<thead><tr><th>人员</th><th>类型</th>' +
      data.businesses.map((b) => `<th class="num">${escapeHtml(b.name)}<br><small style="font-weight:500">(${escapeHtml(b.unit)})</small></th>`).join('') +
      '</tr></thead>';
    const tbody = data.members
      .map((m) => {
        const cols = data.businesses
          .map((b) => {
            const val = data.targetMap[`${m.id}_${b.id}`] ?? 0;
            return `<td class="num"><input type="number" min="0" step="1" class="matrix-input" data-uid="${m.id}" data-bid="${b.id}" value="${val}" /></td>`;
          })
          .join('');
        return `<tr><td><strong>${escapeHtml(m.name)}</strong><div class="muted">${escapeHtml(m.phone)}</div></td><td>${memberBadge(m.memberType, m.memberTypeLabel)}</td>${cols}</tr>`;
      })
      .join('');
    $('target-matrix-table').innerHTML = thead + `<tbody>${tbody}</tbody>`;
  } catch (err) {
    toast(err.message, 'err');
  }
}

async function saveTargetMatrix() {
  const cid = $('admin-target-campaign').value;
  if (!cid) return;
  const items = [];
  document.querySelectorAll('#target-matrix-table .matrix-input').forEach((inp) => {
    items.push({
      userId: Number(inp.dataset.uid),
      businessId: Number(inp.dataset.bid),
      targetValue: Number(inp.value || 0),
    });
  });
  try {
    const res = await api(`/api/campaigns/${cid}/targets`, { method: 'PUT', body: { items } });
    toast(`目标已保存（有效目标 ${res.updated} 项）`);
    renderCampaignsTable();
  } catch (err) {
    toast(err.message, 'err');
  }
}

async function uploadExcelFile(file) {
  const cid = $('admin-target-campaign').value;
  if (!file) return;
  if (!cid) return toast('请先选择一个目标周期', 'err');
  const fd = new FormData();
  fd.append('file', file);
  try {
    const res = await api(`/api/campaigns/${cid}/import`, { method: 'POST', body: fd });
    const box = $('import-result');
    box.classList.remove('hidden');
    box.innerHTML = `导入成功：处理 <strong>${res.rowCount}</strong> 行人员，更新 <strong>${res.upsertedTargets}</strong> 条目标${
      res.createdUsers ? `，自动新建账号 ${res.createdUsers} 个（初始密码 123456）` : ''
    }${res.createdBusinesses ? `，自动新增业务 ${res.createdBusinesses} 项` : ''}。${
      res.warnings?.length ? `<div style="color:#b45309;margin-top:4px;">提示：${escapeHtml(res.warnings.join('；'))}</div>` : ''
    }`;
    toast('Excel 目标导入成功');
    await refreshMetaLists();
    loadTargetMatrix();
  } catch (err) {
    toast(err.message, 'err');
  }
}

async function loadUsersTable() {
  const res = await api('/api/users');
  const users = res.users || [];
  $('users-count').textContent = `${users.length} 人`;
  $('users-table').innerHTML =
    '<thead><tr><th>姓名 / 门店</th><th>手机号</th><th>身份类型</th><th>片区</th><th>状态</th><th>操作</th></tr></thead><tbody>' +
    users
      .map(
        (u) => `
      <tr>
        <td><strong>${escapeHtml(u.name)}</strong></td>
        <td class="num" style="text-align:left">${escapeHtml(u.phone)}</td>
        <td>${memberBadge(u.memberType, u.memberTypeLabel)}</td>
        <td>${escapeHtml(u.area || '-')}</td>
        <td>${u.isActive ? '<span class="badge badge-ok">正常</span>' : '<span class="badge badge-danger">停用</span>'}</td>
        <td style="display:flex;gap:6px;">
          <button class="btn btn-outline btn-sm user-reset-btn" type="button" data-id="${u.id}">重置密码</button>
          ${
            u.id !== state.user.id
              ? `<button class="btn btn-outline btn-sm user-toggle-btn" type="button" data-id="${u.id}" data-active="${u.isActive ? 1 : 0}">${u.isActive ? '停用' : '启用'}</button>`
              : ''
          }
        </td>
      </tr>
    `
      )
      .join('') +
    '</tbody>';

  document.querySelectorAll('.user-reset-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('确认将该账号密码重置为 123456 吗？')) return;
      await api(`/api/users/${btn.dataset.id}`, { method: 'PATCH', body: { resetPassword: '123456' } });
      toast('密码已重置为 123456');
    });
  });
  document.querySelectorAll('.user-toggle-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const next = btn.dataset.active !== '1';
      await api(`/api/users/${btn.dataset.id}`, { method: 'PATCH', body: { isActive: next } });
      toast(next ? '已启用' : '已停用');
      loadUsersTable();
    });
  });
}

async function loadBizTable() {
  const res = await api('/api/businesses');
  const list = res.businesses || [];
  $('biz-table').innerHTML =
    '<thead><tr><th>业务名称</th><th>单位</th><th>重点业务</th><th>任务框内容（成员可见）</th><th>操作</th></tr></thead><tbody>' +
    list
      .map(
        (b) => `
      <tr>
        <td><strong>${escapeHtml(b.name)}</strong></td>
        <td>${escapeHtml(b.unit)}</td>
        <td>${b.isKey ? '<span class="badge badge-key">重点业务</span>' : '<span class="badge">普通业务</span>'}</td>
        <td>
          <input type="text" class="biz-note-input" data-id="${b.id}" maxlength="200" placeholder="输入成员任务框展示内容" value="${escapeHtml(b.adminNote || '')}" />
        </td>
        <td style="display:flex;gap:6px;">
          <button class="btn btn-primary btn-sm biz-note-save-btn" type="button" data-id="${b.id}">保存内容</button>
          <button class="btn btn-outline btn-sm biz-key-btn" type="button" data-id="${b.id}" data-key="${b.isKey ? 1 : 0}">
            ${b.isKey ? '取消重点' : '设为重点'}
          </button>
        </td>
      </tr>
    `
      )
      .join('') +
    '</tbody>';

  document.querySelectorAll('.biz-note-save-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.id;
      const inp = document.querySelector(`.biz-note-input[data-id="${id}"]`);
      btn.disabled = true;
      try {
        await api(`/api/businesses/${id}`, {
          method: 'PATCH',
          body: { adminNote: inp ? inp.value : '' },
        });
        toast('任务框内容已保存');
        await refreshMetaLists();
      } catch (err) {
        toast(err.message, 'err');
      } finally {
        btn.disabled = false;
      }
    });
  });

  document.querySelectorAll('.biz-key-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const next = btn.dataset.key !== '1';
      await api(`/api/businesses/${btn.dataset.id}`, { method: 'PATCH', body: { isKey: next } });
      toast(next ? '已设为重点业务' : '已改为普通业务');
      await refreshMetaLists();
      loadBizTable();
    });
  });
}

// ================= SUBPAGE: PROFILE =================
function renderProfile() {
  const u = state.user;
  if (!u) return;
  $('profile-info').innerHTML = `
    <div class="profile-row">
      <div class="profile-avatar">${escapeHtml(u.name.slice(0, 1))}</div>
      <div>
        <div style="font-size:16px;font-weight:700;display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          ${escapeHtml(u.name)}
          ${memberBadge(u.memberType, u.memberTypeLabel)}
        </div>
        <div class="muted" style="margin-top:4px;">登录手机号：${escapeHtml(u.phone)}${u.area ? ` · ${escapeHtml(u.area)}` : ''}</div>
      </div>
    </div>
  `;
}

async function loadAppMeta() {
  try {
    const meta = await api('/api/app-meta');
    if (meta.hasApk) {
      const mb = (meta.apkSize / 1024 / 1024).toFixed(2);
      $('apk-status-text').textContent = `当前版本 v${meta.version}（${mb} MB），点击下载后可直接发微信群安装：`;
      $('apk-download-link').classList.remove('hidden');
    } else {
      $('apk-status-text').textContent = `当前版本 v${meta.version}。打包 APK 后，将 grid-manager.apk 放入服务器 public/downloads/ 目录即可开启群内一键下载。`;
      $('apk-download-link').classList.add('hidden');
    }
  } catch (_) {}
}

// ================= EVENTS =================
function bindEvents() {
  window.addEventListener('resize', () => {
    state.charts.biz?.resize();
    state.charts.channel?.resize();
  });

  // Browser / Android back button navigation between Level 2 and Level 1
  window.addEventListener('popstate', (e) => {
    if (!state.user) return;
    const st = e.state;
    if (st && st.level === 'subpage' && st.tab) {
      openSubpage(st.tab, { adminSub: st.adminSub, pushHistory: false });
    } else {
      openHome(false);
    }
  });

  $('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('login-btn');
    btn.disabled = true;
    try {
      const res = await api('/api/auth/login', {
        method: 'POST',
        body: { phone: $('login-phone').value, password: $('login-password').value },
      });
      toast(`欢迎回来，${res.user.name}`);
      const me = await api('/api/auth/me');
      await enterApp(res.user, me.today);
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      btn.disabled = false;
    }
  });

  // Level-1 navigation buttons
  document.querySelectorAll('[data-open]').forEach((btn) => {
    btn.addEventListener('click', () => openSubpage(btn.dataset.open));
  });
  $('home-admin-btn').addEventListener('click', () => openSubpage('admin', { adminSub: 'poster' }));
  $('home-profile-btn').addEventListener('click', () => openSubpage('profile'));
  $('subpage-back-btn').addEventListener('click', () => openHome(true));

  // Level-1 Poster actions & Lightbox
  $('poster-zoom-btn').addEventListener('click', openPosterLightbox);
  $('poster-open-zoom-btn').addEventListener('click', openPosterLightbox);
  $('poster-quick-upload-btn').addEventListener('click', () => openSubpage('admin', { adminSub: 'poster' }));
  $('poster-empty-upload-btn').addEventListener('click', () => openSubpage('admin', { adminSub: 'poster' }));
  const closeLightbox = () => $('poster-lightbox').classList.add('hidden');
  $('lightbox-close-btn').addEventListener('click', closeLightbox);
  $('poster-lightbox').addEventListener('click', (e) => {
    if (e.target === $('poster-lightbox')) closeLightbox();
  });

  // Level-1 Admin quick strip
  $('qa-poster').addEventListener('click', () => openSubpage('admin', { adminSub: 'poster' }));
  $('qa-import').addEventListener('click', () => openSubpage('admin', { adminSub: 'campaigns' }));
  $('qa-export').addEventListener('click', () => openSubpage('admin', { adminSub: 'export' }));
  $('qa-users').addEventListener('click', () => openSubpage('admin', { adminSub: 'users' }));

  // Admin promo banner form
  $('banner-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = $('banner-text-input')?.value || '';
    const activeDate = $('banner-date-input')?.value || '';
    try {
      await api('/api/banner', { method: 'PUT', body: { text, activeDate } });
      toast(text.trim() ? '临时横幅已发布' : '横幅已撤下');
    } catch (err) {
      toast(err.message, 'err');
    }
  });
  $('banner-clear-btn')?.addEventListener('click', async () => {
    try {
      await api('/api/banner', { method: 'PUT', body: { text: '', activeDate: '' } });
      if ($('banner-text-input')) $('banner-text-input').value = '';
      if ($('banner-date-input')) $('banner-date-input').value = '';
      toast('已撤下临时横幅');
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  // Admin poster upload form
  $('poster-file-input').addEventListener('change', (e) => {
    const f = e.target.files?.[0];
    if (f) setPendingPosterFile(f);
  });
  const pdz = $('poster-dropzone');
  pdz.addEventListener('dragover', (e) => {
    e.preventDefault();
    pdz.classList.add('dragover');
  });
  pdz.addEventListener('dragleave', () => pdz.classList.remove('dragover'));
  pdz.addEventListener('drop', (e) => {
    e.preventDefault();
    pdz.classList.remove('dragover');
    const f = e.dataTransfer?.files?.[0];
    if (f) setPendingPosterFile(f);
  });
  $('upload-poster-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.pendingPosterFile) {
      return toast('请先选择一张图片', 'err');
    }
    const btn = $('poster-upload-submit');
    btn.disabled = true;
    try {
      const fd = new FormData();
      fd.append('posterDate', $('poster-date-input').value || state.today);
      fd.append('title', $('poster-title-input').value || '');
      fd.append('file', state.pendingPosterFile);
      await api('/api/posters', { method: 'POST', body: fd });
      toast('当日图片已发布到首页');
      state.pendingPosterFile = null;
      $('poster-file-input').value = '';
      $('poster-file-label').textContent = '点击选择或拖拽图片文件（JPG / PNG / WebP）';
      $('poster-preview-wrap').classList.add('hidden');
      $('poster-title-input').value = '';
      loadPosterHistory();
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      btn.disabled = false;
    }
  });

  // Dashboard filters
  $('dash-campaign').addEventListener('change', loadDashboard);
  $('dash-date').addEventListener('change', loadDashboard);
  $('dash-member-type').addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    $('dash-member-type').querySelectorAll('.seg-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    state.dash.memberType = btn.dataset.val;
    loadDashboard();
  });
  $('dash-export-btn').addEventListener('click', () => {
    const cid = $('dash-campaign').value;
    const date = $('dash-date').value || state.today;
    const qs = new URLSearchParams({ date, memberType: state.dash.memberType });
    if (cid) qs.set('campaignId', cid);
    window.location.href = `/api/export/daily?${qs}`;
  });
  $('copy-unreported-btn').addEventListener('click', async () => {
    const snap = state.dash.snapshot;
    const unrep = snap?.unreportedMembers || [];
    if (unrep.length === 0) return toast('今日全员已填报，无需催报');
    const names = unrep.map((m) => `@${m.name}`).join('、');
    const text = `【今日报数提醒 ${snap.reportDate}】「${snap.campaign.name}」以下同事尚未提交今日完成值，请尽快打开网格先锋 App 填报：${names}`;
    try {
      await navigator.clipboard.writeText(text);
      toast('已复制催报话术，可直接粘贴到微信群');
    } catch {
      prompt('请手动复制以下催报文本：', text);
    }
  });

  // Proxy edit modal
  const closeProxy = () => $('proxy-modal').classList.add('hidden');
  $('proxy-close-btn').addEventListener('click', closeProxy);
  $('proxy-cancel-btn').addEventListener('click', closeProxy);
  $('proxy-save-btn').addEventListener('click', async () => {
    const ctx = state.proxyContext;
    if (!ctx) return;
    const items = [];
    document.querySelectorAll('.proxy-val-input').forEach((inp) => {
      items.push({ businessId: Number(inp.dataset.bid), actualValue: Number(inp.value || 0) });
    });
    try {
      await api('/api/admin/reports', { method: 'POST', body: { ...ctx, items } });
      toast('代填完成值已保存');
      closeProxy();
      loadDashboard();
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  // Report tab
  $('rep-campaign').addEventListener('change', () => {
    const cid = Number($('rep-campaign').value);
    const camp = state.campaigns.find((c) => c.id === cid);
    const curDate = $('rep-date').value || state.today;
    if (camp && (curDate < camp.startDate || curDate > camp.endDate)) {
      $('rep-date').value = camp.endDate;
    }
    loadMyReport();
  });
  $('rep-date').addEventListener('change', loadMyReport);
  $('rep-save-btn').addEventListener('click', saveMyReport);

  // Leaderboard filters
  $('lb-campaign').addEventListener('change', loadLeaderboard);
  $('lb-business').addEventListener('change', loadLeaderboard);
  $('lb-date').addEventListener('change', loadLeaderboard);
  $('lb-scope').addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    $('lb-scope').querySelectorAll('.seg-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    state.lb.scope = btn.dataset.val;
    loadLeaderboard();
  });
  $('lb-member-type').addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    $('lb-member-type').querySelectorAll('.seg-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    state.lb.memberType = btn.dataset.val;
    loadLeaderboard();
  });

  // Admin subtabs
  $('admin-subtabs').addEventListener('click', (e) => {
    const btn = e.target.closest('.subtab');
    if (btn) loadAdminSub(btn.dataset.sub);
  });

  // Create campaign
  $('camp-cycle-type').addEventListener('change', syncCampaignEndDate);
  $('camp-start-date').addEventListener('change', syncCampaignEndDate);
  $('camp-name').addEventListener('input', () => {
    $('camp-name').dataset.edited = $('camp-name').value ? '1' : '';
  });
  $('create-campaign-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await api('/api/campaigns', {
        method: 'POST',
        body: {
          name: $('camp-name').value,
          cycleType: $('camp-cycle-type').value,
          startDate: $('camp-start-date').value,
          endDate: $('camp-end-date').value,
          remark: $('camp-remark').value,
          cloneFromCampaignId: $('camp-clone-from').value || null,
        },
      });
      toast(`已创建周期：${res.name}`);
      $('camp-name').value = '';
      $('camp-name').dataset.edited = '';
      $('camp-remark').value = '';
      await renderCampaignsTable();
      $('admin-target-campaign').value = String(res.id);
      loadTargetMatrix();
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  // Target matrix & Excel dropzone
  $('admin-target-campaign').addEventListener('change', loadTargetMatrix);
  $('save-matrix-btn').addEventListener('click', saveTargetMatrix);
  $('download-template-btn').addEventListener('click', () => {
    window.location.href = '/api/import/template';
  });
  $('import-excel-input').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    await uploadExcelFile(file);
  });
  const dz = $('excel-dropzone');
  dz.addEventListener('dragover', (e) => {
    e.preventDefault();
    dz.classList.add('dragover');
  });
  dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
  dz.addEventListener('drop', async (e) => {
    e.preventDefault();
    dz.classList.remove('dragover');
    const file = e.dataTransfer?.files?.[0];
    if (file) await uploadExcelFile(file);
  });

  // Export
  $('exp-download-btn').addEventListener('click', () => {
    const cid = $('exp-campaign').value;
    const date = $('exp-date').value || state.today;
    const mt = $('exp-member-type').value;
    const qs = new URLSearchParams({ date, memberType: mt });
    if (cid) qs.set('campaignId', cid);
    window.location.href = `/api/export/daily?${qs}`;
  });

  // Create user
  $('create-user-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const mt = $('u-member-type').value;
    try {
      await api('/api/users', {
        method: 'POST',
        body: {
          phone: $('u-phone').value,
          name: $('u-name').value,
          role: mt === 'director' ? 'admin' : 'member',
          memberType: mt,
          area: $('u-area').value,
          password: $('u-password').value || '123456',
        },
      });
      toast('人员添加成功');
      $('u-phone').value = '';
      $('u-name').value = '';
      $('u-area').value = '';
      loadUsersTable();
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  // Create business
  $('create-biz-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/businesses', {
        method: 'POST',
        body: {
          name: $('b-name').value,
          unit: $('b-unit').value || '户',
          isKey: $('b-iskey').value === '1',
          adminNote: $('b-note')?.value || '',
        },
      });
      toast('业务指标已添加');
      $('b-name').value = '';
      if ($('b-note')) $('b-note').value = '';
      await refreshMetaLists();
      loadBizTable();
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  // Profile actions
  $('change-pass-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/auth/password', {
        method: 'POST',
        body: { oldPassword: $('cp-old').value, newPassword: $('cp-new').value },
      });
      toast('密码修改成功');
      $('cp-old').value = '';
      $('cp-new').value = '';
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  $('logout-btn').addEventListener('click', async () => {
    await api('/api/auth/logout', { method: 'POST' });
    toast('已退出登录');
    showLogin();
  });
}

async function boot() {
  bindEvents();
  renderIcons();
  try {
    const res = await api('/api/auth/me');
    if (res.user) {
      await enterApp(res.user, res.today);
    } else {
      showLogin();
    }
  } catch {
    showLogin();
  }
}

boot();
