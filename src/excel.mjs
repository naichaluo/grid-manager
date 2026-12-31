import ExcelJS from 'exceljs';
import { MEMBER_TYPE_LABELS } from './analytics.mjs';

const HEADER_FILL = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FF0066CC' },
};
const SUBHEADER_FILL = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FFEBF3FC' },
};
const TOTAL_FILL = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FFFFF7E6' },
};
const HEADER_FONT = { name: '微软雅黑', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
const BODY_FONT = { name: '微软雅黑', size: 10, color: { argb: 'FF1F2937' } };
const BOLD_FONT = { name: '微软雅黑', size: 10, bold: true, color: { argb: 'FF111827' } };
const THIN_BORDER = {
  top: { style: 'thin', color: { argb: 'FFD1D5DB' } },
  left: { style: 'thin', color: { argb: 'FFD1D5DB' } },
  bottom: { style: 'thin', color: { argb: 'FFD1D5DB' } },
  right: { style: 'thin', color: { argb: 'FFD1D5DB' } },
};

function styleHeaderRow(row) {
  row.height = 26;
  row.eachCell((cell) => {
    cell.fill = HEADER_FILL;
    cell.font = HEADER_FONT;
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    cell.border = THIN_BORDER;
  });
}

function autoFitColumns(ws, minWidth = 10, maxWidth = 30) {
  ws.columns.forEach((col) => {
    let maxLen = minWidth;
    col.eachCell({ includeEmpty: false }, (cell) => {
      const str = String(cell.value ?? '');
      // CJK characters count as ~2 width
      let width = 0;
      for (const ch of str) {
        width += ch.charCodeAt(0) > 255 ? 2.1 : 1.1;
      }
      if (width + 3 > maxLen) maxLen = width + 3;
    });
    col.width = Math.min(Math.ceil(maxLen), maxWidth);
  });
}

/**
 * Generate downloadable Excel target import template pre-filled with active members & businesses.
 */
export async function buildImportTemplateBuffer(db) {
  const wb = new ExcelJS.Workbook();
  wb.creator = '网格先锋目标管理平台';

  const members = db.prepare(`
    SELECT phone, name, member_type, area
    FROM users
    WHERE is_active = 1 AND role = 'member' AND member_type IN ('agent', 'sales')
    ORDER BY member_type ASC, id ASC
  `).all();

  const businesses = db.prepare(`
    SELECT id, name, unit
    FROM businesses
    WHERE is_active = 1
    ORDER BY is_key DESC, sort_order ASC, id ASC
  `).all();

  const ws = wb.addWorksheet('目标导入模板', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });

  const headers = ['手机号', '姓名', '人员类型', '片区', ...businesses.map((b) => b.name)];
  ws.addRow(headers);
  styleHeaderRow(ws.getRow(1));

  if (members.length > 0) {
    for (const m of members) {
      const row = ws.addRow([
        m.phone,
        m.name,
        MEMBER_TYPE_LABELS[m.member_type] || '直销队员',
        m.area || '',
        ...businesses.map(() => 0),
      ]);
      row.height = 22;
      row.eachCell((cell, colIdx) => {
        cell.font = BODY_FONT;
        cell.border = THIN_BORDER;
        cell.alignment = { vertical: 'middle', horizontal: colIdx <= 4 ? 'center' : 'right' };
      });
    }
  } else {
    // Provide 2 example rows when no members exist yet
    const examples = [
      ['13900001001', '示例代理商门店', '代理商', '城关片区', ...businesses.map(() => 5)],
      ['13900002001', '示例直销队员', '直销队员', '城关片区', ...businesses.map(() => 3)],
    ];
    for (const ex of examples) {
      const row = ws.addRow(ex);
      row.height = 22;
      row.eachCell((cell) => {
        cell.font = BODY_FONT;
        cell.border = THIN_BORDER;
      });
    }
  }
  autoFitColumns(ws, 12, 26);

  const wsHelp = wb.addWorksheet('填写说明');
  wsHelp.addRow(['目标导入填写说明']).font = { name: '微软雅黑', size: 14, bold: true, color: { argb: 'FF0066CC' } };
  const tips = [
    '1. 必须保留「手机号」和「姓名」两列；手机号作为唯一账号识别。',
    '2. 「人员类型」可填：代理商 或 直销队员（若系统中无该手机号，导入时会自动创建账号，默认初始密码 123456）。',
    '3. 第 5 列起每一列代表一项业务目标（如：宽带新增、手机放号、智家组网），可直接新增列，系统会自动识别并创建新业务。',
    '4. 单元格填写数字表示该人员在本周期的对应目标值；留空或填 0 表示不分配该项目标。',
    '5. 支持重复导入：同一周期内重新导入会更新对应人员的目标值，不会丢失已填报的完成记录。',
  ];
  tips.forEach((t) => {
    const r = wsHelp.addRow([t]);
    r.height = 22;
    r.getCell(1).font = BODY_FONT;
  });
  wsHelp.getColumn(1).width = 96;

  return Buffer.from(await wb.xlsx.writeBuffer());
}

function normalizeCellString(val) {
  if (val === null || val === undefined) return '';
  if (typeof val === 'object') {
    if (val.text) return String(val.text).trim();
    if (val.result !== undefined) return String(val.result).trim();
    if (Array.isArray(val.richText)) return val.richText.map((x) => x.text || '').join('').trim();
  }
  return String(val).trim();
}

function normalizeMemberType(val) {
  const s = normalizeCellString(val);
  if (s.includes('代理') || s.toLowerCase() === 'agent' || s.includes('渠道') || s.includes('门店')) {
    return 'agent';
  }
  if (s.includes('经理') || s.toLowerCase() === 'manager') {
    return 'manager';
  }
  return 'sales';
}

/**
 * Parse uploaded Excel (.xlsx) buffer into structured target rows.
 * Supports wide table (手机号, 姓名, 人员类型, 片区, 业务1, 业务2, ...)
 */
export async function parseTargetExcelBuffer(buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  const ws = wb.worksheets[0];
  if (!ws || ws.rowCount < 2) {
    throw new Error('Excel 表格为空或缺少数据行');
  }

  const headerRow = ws.getRow(1);
  const headers = [];
  headerRow.eachCell({ includeEmpty: true }, (cell, colNumber) => {
    headers[colNumber] = normalizeCellString(cell.value);
  });

  let phoneCol = -1;
  let nameCol = -1;
  let typeCol = -1;
  let areaCol = -1;
  const bizCols = [];

  for (let c = 1; c < headers.length; c++) {
    const h = headers[c];
    if (!h) continue;
    if (/手机号|电话|账号|phone/i.test(h)) {
      phoneCol = c;
    } else if (/类型|角色|身份|分类|type/i.test(h)) {
      typeCol = c;
    } else if (/姓名|名称|人员|门店|name/i.test(h)) {
      nameCol = c;
    } else if (/片区|区域|乡镇|分组|area/i.test(h)) {
      areaCol = c;
    } else if (/备注|说明|序号|编号/.test(h)) {
      continue;
    } else {
      bizCols.push({ col: c, name: h });
    }
  }

  if (phoneCol === -1) {
    throw new Error('未识别到「手机号」列，请先下载标准导入模板');
  }
  if (bizCols.length === 0) {
    throw new Error('未识别到任何业务目标列（如：宽带新增、手机放号）');
  }

  const rows = [];
  const errors = [];

  for (let r = 2; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const phoneRaw = normalizeCellString(row.getCell(phoneCol).value).replace(/\s+/g, '');
    const name = nameCol > 0 ? normalizeCellString(row.getCell(nameCol).value) : '';
    if (!phoneRaw && !name) continue; // skip blank row

    if (!phoneRaw) {
      errors.push(`第 ${r} 行缺少手机号（姓名：${name || '未知'}）`);
      continue;
    }

    const memberType = typeCol > 0 ? normalizeMemberType(row.getCell(typeCol).value) : 'sales';
    const area = areaCol > 0 ? normalizeCellString(row.getCell(areaCol).value) : '';
    const targets = {};

    for (const bc of bizCols) {
      const raw = normalizeCellString(row.getCell(bc.col).value);
      if (raw === '') continue;
      const num = Number(raw);
      if (Number.isNaN(num) || num < 0) {
        errors.push(`第 ${r} 行「${bc.name}」目标值无效：${raw}`);
        continue;
      }
      targets[bc.name] = num;
    }

    rows.push({
      rowNum: r,
      phone: phoneRaw,
      name: name || phoneRaw,
      memberType,
      area,
      targets,
    });
  }

  if (rows.length === 0) {
    throw new Error('未读取到有效的人员目标行');
  }

  return {
    businessNames: bizCols.map((b) => b.name),
    rows,
    errors,
  };
}

/**
 * Generate styled daily + campaign summary Excel report.
 */
export async function buildDailyExportBuffer(snapshot, leaderboardRows = []) {
  const wb = new ExcelJS.Workbook();
  wb.creator = '网格先锋目标管理平台';

  const { campaign, reportDate, businesses, members } = snapshot;
  const rankMap = new Map(leaderboardRows.map((r) => [r.userId, r.rank]));

  // Sheet 1: 当日完成明细
  const wsDaily = wb.addWorksheet('当日完成明细', {
    views: [{ state: 'frozen', ySplit: 2 }],
  });

  const titleText = `${campaign ? campaign.name : '目标周期'} — ${reportDate} 当日完成值明细`;
  const dailyHeaders = [
    '姓名',
    '手机号',
    '人员类型',
    '片区',
    ...businesses.map((b) => `${b.name}(当日)`),
    '当日合计',
    '当日填报状态',
    '最后填报时间',
    '备注',
  ];

  wsDaily.addRow([titleText]);
  wsDaily.mergeCells(1, 1, 1, dailyHeaders.length);
  const tCell = wsDaily.getCell(1, 1);
  tCell.font = { name: '微软雅黑', size: 13, bold: true, color: { argb: 'FF003D82' } };
  tCell.fill = SUBHEADER_FILL;
  tCell.alignment = { vertical: 'middle', horizontal: 'center' };
  wsDaily.getRow(1).height = 30;

  wsDaily.addRow(dailyHeaders);
  styleHeaderRow(wsDaily.getRow(2));

  const dailyTotals = new Array(businesses.length).fill(0);
  let grandDailyTotal = 0;

  for (const m of members) {
    const bizVals = businesses.map((b, i) => {
      const v = m.items[b.id]?.todayActual ?? 0;
      dailyTotals[i] += v;
      return v;
    });
    grandDailyTotal += m.totalTodayActual;
    const row = wsDaily.addRow([
      m.name,
      m.phone,
      m.memberTypeLabel,
      m.area || '',
      ...bizVals,
      m.totalTodayActual,
      m.reportedToday ? '已填报' : '未填报',
      m.lastReportTime ? m.lastReportTime.replace('T', ' ').slice(0, 16) : '',
      m.noteSummary || '',
    ]);
    row.height = 22;
    row.eachCell((cell, colIdx) => {
      cell.font = BODY_FONT;
      cell.border = THIN_BORDER;
      if (colIdx > 4 && colIdx <= 5 + businesses.length) {
        cell.alignment = { vertical: 'middle', horizontal: 'right' };
      } else {
        cell.alignment = { vertical: 'middle', horizontal: 'center' };
      }
      if (colIdx === 6 + businesses.length && !m.reportedToday) {
        cell.font = { ...BODY_FONT, color: { argb: 'FFDC2626' }, bold: true };
      }
    });
  }

  const totalDailyRow = wsDaily.addRow([
    '合计',
    `共 ${members.length} 人`,
    '',
    '',
    ...dailyTotals,
    grandDailyTotal,
    `已报 ${snapshot.summary.reportedTodayCount}/${members.length}`,
    '',
    '',
  ]);
  totalDailyRow.height = 24;
  totalDailyRow.eachCell((cell, colIdx) => {
    cell.fill = TOTAL_FILL;
    cell.font = BOLD_FONT;
    cell.border = THIN_BORDER;
    cell.alignment = { vertical: 'middle', horizontal: colIdx > 4 && colIdx <= 5 + businesses.length ? 'right' : 'center' };
  });
  autoFitColumns(wsDaily, 11, 28);

  // Sheet 2: 周期累计进度汇总
  const wsCum = wb.addWorksheet('周期累计进度汇总', {
    views: [{ state: 'frozen', ySplit: 2 }],
  });
  const cumHeaders = ['排名', '姓名', '手机号', '人员类型', '片区'];
  for (const b of businesses) {
    cumHeaders.push(`${b.name}-目标`, `${b.name}-累计`, `${b.name}-完成率`);
  }
  cumHeaders.push('总目标', '累计完成', '综合完成率');

  wsCum.addRow([`${campaign ? `${campaign.name} (${campaign.start_date} 至 ${campaign.end_date})` : '周期汇总'} — 累计完成进度`]);
  wsCum.mergeCells(1, 1, 1, cumHeaders.length);
  const cCell = wsCum.getCell(1, 1);
  cCell.font = { name: '微软雅黑', size: 13, bold: true, color: { argb: 'FF003D82' } };
  cCell.fill = SUBHEADER_FILL;
  cCell.alignment = { vertical: 'middle', horizontal: 'center' };
  wsCum.getRow(1).height = 30;

  wsCum.addRow(cumHeaders);
  styleHeaderRow(wsCum.getRow(2));

  const sortedMembers = [...members].sort((a, b) => (rankMap.get(a.userId) ?? 999) - (rankMap.get(b.userId) ?? 999));
  for (const m of sortedMembers) {
    const vals = [rankMap.get(m.userId) ?? '-', m.name, m.phone, m.memberTypeLabel, m.area || ''];
    for (const b of businesses) {
      const it = m.items[b.id];
      vals.push(it ? it.targetValue : 0, it ? it.cumActual : 0, it ? `${it.rate}%` : '0%');
    }
    vals.push(m.totalTarget, m.totalCumActual, `${m.overallRate}%`);
    const row = wsCum.addRow(vals);
    row.height = 22;
    row.eachCell((cell, colIdx) => {
      cell.font = BODY_FONT;
      cell.border = THIN_BORDER;
      cell.alignment = { vertical: 'middle', horizontal: colIdx <= 5 ? 'center' : 'right' };
    });
  }
  autoFitColumns(wsCum, 10, 24);

  return Buffer.from(await wb.xlsx.writeBuffer());
}
