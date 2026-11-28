// Cloudflare Durable Object SQLite adapter.
// Keeps the rest of the accounting code synchronous, exactly like node:sqlite.

export function createCloudDbAdapter() {
  // Only immutable-between-writes ledger reads are reused. Market/history/auth
  // limiter data stay live; cache ownership follows the DO storage, not a global
  // request context. Never cache SQL we cannot classify conservatively.
  const states = new WeakMap();
  const stable = new Set(['assets','transactions','settings','dca_plans','dca_executions','manual_fund_orders']);
  const stateFor = current => {
    if (!states.has(current)) states.set(current, {reads:new Map(), frames:[]});
    return states.get(current);
  };
  const dependencies = query => {
    if (!/^\s*SELECT\b/i.test(query) || /;|\b(?:JOIN|UNION|INTERSECT|EXCEPT|random|date|time|datetime|strftime|unixepoch|julianday|current_timestamp|current_date|current_time|last_insert_rowid|changes)\b/i.test(query)) return null;
    if ((query.match(/\bSELECT\b/gi) || []).length !== 1) return null;
    const matches = [...query.matchAll(/\bFROM\s+([a-z_][a-z_0-9]*)/gi)];
    if (matches.length !== 1 || !stable.has(matches[0][1].toLowerCase())) return null;
    // Comma joins and quoted/schema-qualified identifiers are not supported.
    const tail = query.slice(matches[0].index + matches[0][0].length).split(/\b(?:WHERE|ORDER|GROUP|LIMIT|HAVING)\b/i)[0];
    return /[,.("`\[]/.test(tail) ? null : matches[0][1].toLowerCase();
  };
  const invalidate = (current, query) => {
    const match = query.match(/^\s*(?:INSERT\s+(?:OR\s+\w+\s+)?INTO|REPLACE\s+INTO|UPDATE\s+(?:OR\s+\w+\s+)?|DELETE\s+FROM)\s*([a-z_][a-z_0-9]*)\b/i);
    if (match && !stable.has(match[1].toLowerCase()) && !query.includes(';')) return;
    // Clearing stable reads together also covers foreign-key cascades.
    const state = stateFor(current);
    state.reads.clear();
    for (const frame of state.frames) frame.dirty = true;
  };
  // Worker 模块会被多个 Durable Object 生命周期复用，不能把某一次构造时的
  // storage 永久闭包下来。每次同步数据库调用都取当前请求绑定的存储实例。
  const storage = () => {
    const current = globalThis.__ASSET_TRACKER_DB_STORAGE__;
    if (!current) throw new Error('Cloud database context is not available');
    return current;
  };
  const all = (query, ...params) => {
    const current = storage(), state = stateFor(current);
    const cacheable = dependencies(query);
    const key = cacheable ? JSON.stringify([query, params], (_, value) => typeof value === 'bigint' ? {bigint:String(value)} : value) : null;
    const hit = key && state.reads.get(key);
    if (hit && Date.now() - hit.at < 60000) return structuredClone(hit.rows);
    if (!/^\s*(?:SELECT|PRAGMA|EXPLAIN)\b/i.test(query)) invalidate(current, query);
    const rows = current.sql.exec(query, ...params).toArray();
    if (key && rows.length <= 5000) {
      state.reads.delete(key);
      while (state.reads.size >= 64 || [...state.reads.values()].reduce((n, entry) => n + entry.rows.length, rows.length) > 10000) state.reads.delete(state.reads.keys().next().value);
      state.reads.set(key, {at:Date.now(), rows:structuredClone(rows)});
    }
    return rows;
  };
  const get = (query, ...params) => all(query, ...params)[0] ?? null;
  const run = (query, ...params) => {
    const current = storage(), sql = current.sql;
    invalidate(current, query);
    const cursor = sql.exec(query, ...params);
    // Fully consume the cursor so rowsWritten is final before it is returned.
    cursor.toArray();
    const row = sql.exec('SELECT last_insert_rowid() AS id').toArray()[0];
    return { changes: Number(cursor.rowsWritten || 0), lastInsertRowid: Number(row?.id || 0) };
  };
  const value = (query, ...params) => {
    const row = get(query, ...params);
    return row ? (Object.values(row)[0] ?? null) : null;
  };
  const tx = (fn) => {
    const current = storage(), state = stateFor(current), frame = {dirty:false};
    state.frames.push(frame);
    try { return current.transactionSync(fn); }
    finally {
      state.frames.pop();
      if (frame.dirty) state.reads.clear();
    }
  };
  return { all, get, run, value, tx };
}
