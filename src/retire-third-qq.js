// One-time removal of the retired third bot's dedicated Durable Object KV data.
// Never scans or changes ledger SQL tables, shared settings, or other channels.
// Repeat the dedicated cleanup once for installations with the older marker.
const MARKER = 'retired-third-qq-v2';
const PREFIXES = ['qq-assistant-v1:', 'qq-relay-job:'];
const EXACT_KEYS = ['qq-relay-index-v1', 'qq-relay-state-v1'];

export async function retireThirdQq(storage, retireNotifications = () => {}) {
  if (await storage.get(MARKER)) return false;
  // Delete in bounded batches. If interrupted, a future initialization safely
  // resumes; the marker is written only after every dedicated key is gone.
  for (const prefix of PREFIXES) {
    while (true) {
      const entries = await storage.list({ prefix, limit: 128 });
      const keys = [...entries.keys()];
      if (!keys.length) break;
      await storage.delete(keys);
    }
  }
  await storage.delete(EXACT_KEYS);
  await retireNotifications();
  await storage.put(MARKER, true);
  return true;
}

// The only SQL changed is the third bot's notification channel/configuration
// and its delivery logs. Preserve Telegram, type rules, and every ledger table.
export function retireThirdQqNotifications(sql) {
  const row = sql.exec("SELECT value FROM settings WHERE key = 'notify_config'").toArray()[0];
  if (row?.value) {
    const config = JSON.parse(row.value);
    let changed = false;
    if (config?.channels && Object.hasOwn(config.channels, 'qq')) {
      delete config.channels.qq; changed = true;
    }
    for (const rule of Object.values(config?.types || {})) {
      if (rule?.channels && Object.hasOwn(rule.channels, 'qq')) {
        delete rule.channels.qq; changed = true;
      }
    }
    if (changed) sql.exec("UPDATE settings SET value = ? WHERE key = 'notify_config'", JSON.stringify(config));
  }
  sql.exec("DELETE FROM notify_log WHERE channel = 'qq'");
}
