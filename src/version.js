// ============================================================
//  版本信息 · 读取 package.json 版本 + 解析 CHANGELOG.md
//  单一真相源：package.json 的 version、根目录的 CHANGELOG.md
// ============================================================

let fsMod = null;
let ROOT = null;
const CLOUD_BUILD = globalThis.__ASSET_TRACKER_BUILD_META__ || null;

if (!CLOUD_BUILD) {
  const { readFileSync, statSync } = await import('node:fs');
  const { join, dirname, resolve } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  fsMod = { readFileSync, statSync };
  ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
}

const LOCAL_PKG_PATH = `${ROOT}/package.json`;
const LOCAL_CHANGELOG_PATH = `${ROOT}/CHANGELOG.md`;

/** 变更分类：中文标题 → 结构化标签 */
const TYPE_MAP = [
  [/^新增|^新功能|^特性|^Added/i, { key: 'added', label: '新增', tone: 'mint' }],
  [/^优化|^改进|^体验|^性能|^Improved/i, { key: 'improved', label: '优化', tone: 'purple' }],
  [/^修复|^Bug|^Fixed|^修正/i, { key: 'fixed', label: '修复', tone: 'accent' }],
  [/^变更|^调整|^Changed/i, { key: 'changed', label: '变更', tone: 'warn' }],
  [/^移除|^删除|^弃用|^Removed/i, { key: 'removed', label: '移除', tone: 'gray' }],
];

function classify(title) {
  for (const [re, meta] of TYPE_MAP) if (re.test(title)) return meta;
  return { key: 'other', label: title.trim() || '其他', tone: 'gray' };
}

// ------------------------------------------------------------
//  应用元信息
// ------------------------------------------------------------
let pkgCache = null;
let pkgMtime = 0;

export function appMeta() {
  if (CLOUD_BUILD?.package) {
    return {
      name: CLOUD_BUILD.package.name || 'asset-tracker',
      version: CLOUD_BUILD.package.version || '0.0.0',
      description: CLOUD_BUILD.package.description || '',
      engines: CLOUD_BUILD.package.engines || {},
    };
  }
  try {
    const st = fsMod.statSync(LOCAL_PKG_PATH);
    if (!pkgCache || st.mtimeMs !== pkgMtime) {
      pkgCache = JSON.parse(fsMod.readFileSync(LOCAL_PKG_PATH, 'utf8'));
      pkgMtime = st.mtimeMs;
    }
  } catch {
    pkgCache = pkgCache || {};
  }
  return {
    name: pkgCache.name || 'asset-tracker',
    version: pkgCache.version || '0.0.0',
    description: pkgCache.description || '',
    engines: pkgCache.engines || {},
  };
}

// ------------------------------------------------------------
//  CHANGELOG.md 解析
// ------------------------------------------------------------
/** `## [1.0.0] - 2026-09-21 · 正式版` / `## 1.0.0 (2026-09-21)` / `## 未发布` */
const VERSION_RE = /^\[?v?([0-9]+(?:\.[0-9]+)*)\]?(?:\s*[-–—(]\s*(\d{4}-\d{2}-\d{2})\s*\)?)?\s*(?:[·|—–-]\s*)?(.*)$/;

/** 去掉 markdown 行内标记，但保留少量结构给前端做高亮 */
function cleanInline(s) {
  return s
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/`(.+?)`/g, '$1')
    .replace(/\[(.+?)\]\((.+?)\)/g, '$1')
    .trim();
}

function parseChangelog(text) {
  const lines = String(text || '').split(/\r?\n/);
  const releases = [];
  let rel = null;
  let group = null;

  const ensureGroup = () => {
    if (!rel) return null;
    if (!group) {
      group = { key: 'note', label: '说明', tone: 'gray', items: [] };
      rel.groups.push(group);
    }
    return group;
  };

  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '');

    // 版本标题
    const h2 = line.match(/^##\s+(?!#)(.+)$/);
    if (h2) {
      const title = h2[1].trim();
      // 跳过「未发布」这类空占位之外的说明性标题
      const m = title.match(VERSION_RE);
      const version = m && m[1] ? m[1] : '';
      rel = {
        version: version || title,
        isVersioned: Boolean(version),
        date: (m && m[2]) || '',
        label: ((m && m[3]) || '').replace(/^[·|—–-]\s*/, '').trim(),
        subtitle: '',
        groups: [],
      };
      // 从标题里去掉「·」残留
      rel.label = rel.label.replace(/^[·|]\s*/, '').trim();
      releases.push(rel);
      group = null;
      continue;
    }

    if (!rel) continue; // 顶部的文件说明段落忽略

    // 分类标题
    const h3 = line.match(/^###\s+(.+)$/);
    if (h3) {
      const meta = classify(h3[1].trim());
      group = { ...meta, items: [] };
      rel.groups.push(group);
      continue;
    }

    // 引用行 → 副标题
    const quote = line.match(/^>\s*(.+)$/);
    if (quote) {
      const t = cleanInline(quote[1]);
      rel.subtitle = rel.subtitle ? `${rel.subtitle} ${t}` : t;
      continue;
    }

    // 列表项（支持 `- ` / `* ` / `+ `，以及缩进的续行合并）
    const bullet = line.match(/^\s*[-*+]\s+(.+)$/);
    if (bullet) {
      const g = ensureGroup();
      if (g) g.items.push(cleanInline(bullet[1]));
      continue;
    }

    // 普通段落：并入当前分组（若还没有分组则作为「说明」）
    const para = line.trim();
    if (para && !/^-{3,}$/.test(para)) {
      const g = ensureGroup();
      if (g) g.items.push(cleanInline(para));
    }
  }

  // 清理 + 统计
  const out = releases
    .map((r) => ({
      ...r,
      groups: r.groups
        .map((g) => ({ ...g, items: g.items.filter(Boolean) }))
        .filter((g) => g.items.length),
    }))
    .filter((r) => r.groups.length || r.subtitle);

  out.forEach((r, i) => {
    r.latest = i === 0;
    r.count = r.groups.reduce((a, g) => a + g.items.length, 0);
  });
  return out;
}

let clCache = null;
let clMtime = 0;

export function readChangelog() {
  if (CLOUD_BUILD?.changelog) {
    if (!clCache) clCache = parseChangelog(CLOUD_BUILD.changelog);
    return { releases: clCache || [], missing: false };
  }
  let text = '';
  let missing = false;
  try {
    const st = fsMod.statSync(LOCAL_CHANGELOG_PATH);
    if (!clCache || st.mtimeMs !== clMtime) {
      text = fsMod.readFileSync(LOCAL_CHANGELOG_PATH, 'utf8');
      clCache = parseChangelog(text);
      clMtime = st.mtimeMs;
    }
  } catch {
    missing = true;
    clCache = clCache || [];
  }
  return { releases: clCache || [], missing };
}

// ------------------------------------------------------------
//  对外聚合
// ------------------------------------------------------------
export function versionInfo() {
  const meta = appMeta();
  const { releases, missing } = readChangelog();
  const current = releases.find((r) => r.version === meta.version) || releases[0] || null;
  return {
    name: meta.name,
    version: meta.version,
    description: meta.description,
    engines: meta.engines,
    releaseCount: releases.length,
    changeCount: releases.reduce((a, r) => a + r.count, 0),
    latest: releases[0] || null,
    current,
    changelog: releases,
    changelogMissing: missing,
    changelogPath: 'CHANGELOG.md',
  };
}
