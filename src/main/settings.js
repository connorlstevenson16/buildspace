// Your settings: a fixed list of keys with allowed values. Anything else is rejected, so the
// window can never write arbitrary data through the settings channel.

export const DEFAULTS = Object.freeze({
  'alerts.when': 'background', // 'background' | 'always' | 'off'
  'alerts.needsYou': true,
  'alerts.finished': true,
  'alerts.failed': true,
  'alerts.team': 'important', // while a team works: 'lead' | 'important' | 'all' | 'quiet'
  'alerts.sound': true,
  'lists.showFinished': false,
});

const ALLOWED = {
  'alerts.when': (v) => ['background', 'always', 'off'].includes(v),
  'alerts.team': (v) => ['lead', 'important', 'all', 'quiet'].includes(v),
};
const isAllowed = (key, value) => (ALLOWED[key] ? ALLOWED[key](value) : typeof value === 'boolean');

export function validateSetting(key, value) {
  if (!Object.hasOwn(DEFAULTS, key)) return { ok: false, error: `Unknown setting: ${key}` };
  if (!isAllowed(key, value)) return { ok: false, error: `Not an allowed value for ${key}` };
  return { ok: true, value };
}

// Stored under "user.<key>" in the settings table; bad or missing values fall back to defaults.
export function readSettings(db) {
  const out = { ...DEFAULTS };
  for (const key of Object.keys(DEFAULTS)) {
    const v = db.getSetting(`user.${key}`, undefined);
    if (v !== undefined && isAllowed(key, v)) out[key] = v;
  }
  return out;
}

export function writeSetting(db, key, value) {
  const check = validateSetting(key, value);
  if (!check.ok) return check;
  db.putSetting(`user.${key}`, value);
  return { ok: true, settings: readSettings(db) };
}
