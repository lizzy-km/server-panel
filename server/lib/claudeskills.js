'use strict';
/**
 * Skills kept in the worker's database (claude_skills): instructions Claude reads along with a request. An admin writes or approves them
 * here. Rows with auto = 1 are notes the worker lets Claude rewrite by itself, one per app that has learning switched on.
 */
const { httpError } = require('./auth');
const worker = require('./claudeworker');

const NAME_RE = /^[A-Za-z0-9_-]{1,45}$/;
const APP_RE = /^[A-Za-z0-9_-]{1,40}$/;
const MAX_NOTES = 8000; // the worker rewrites self-learned notes and keeps them short; skills have no length limit
const TEXT_BYTES = 65535; // what a TEXT column holds: longer skills need the wider type

const text = (v) => `CONVERT(X'${Buffer.from(String(v).replace(/\0/g, ''), 'utf8').toString('hex')}' USING utf8mb4)`;
const checkName = (v) => { const n = String(v || ''); if (!NAME_RE.test(n)) throw httpError(400, 'Skill name: 1-40 letters, digits, - and _'); return n; };

async function target(host, databases) {
  const s = await worker.status(host, databases);
  if (!s.installed) throw httpError(409, 'Install the worker first');
  if (s.location !== 'server') throw httpError(409, 'Skills need the worker’s database on this server');
  return s.database;
}

async function run(host, databases, sql, opts = {}) {
  const db = await target(host, databases);
  try { return await databases.sql(host, 'mysql', sql, { db, ...opts }); } catch (e) {
    if (/claude_skills.*doesn't exist/i.test(e.message)) throw httpError(409, 'Click “Update worker” first: it adds the skills table');
    throw e;
  }
}

async function list(host, databases) {
  const rows = await run(host, databases, 'SELECT name, auto, apps, HEX(instructions), updated_at FROM claude_skills ORDER BY auto, name;', { maxBuffer: 64 * 1024 * 1024 });
  return { skills: rows.map(([name, auto, apps, hex, updatedAt]) => ({ name, auto: auto === '1', apps: apps ? apps.split(',') : [], instructions: Buffer.from(hex || '', 'hex').toString('utf8'), updatedAt })) };
}

function appList(v) {
  const apps = Array.isArray(v) ? v.map(String) : [];
  if (apps.includes('*')) return '*';
  if (apps.length > 40 || !apps.every((a) => APP_RE.test(a))) throw httpError(400, 'Choose apps from the list');
  return apps.join(',');
}

/** Saving is approving. Editing Claude's own notes keeps them as notes of the same app. */
async function save(host, databases, input, user) {
  const name = checkName(input.name);
  const instructions = String(input.instructions || '').replace(/\r\n?/g, '\n').trim();
  const auto = name.startsWith('auto-');
  if (auto && instructions.length > MAX_NOTES) throw httpError(400, `Learned notes: up to ${MAX_NOTES} characters`);
  if (!auto && (!instructions || name.length > 40)) throw httpError(400, instructions ? 'Skill name: up to 40 characters' : 'Write the instructions');
  if (auto) {
    await run(host, databases, `UPDATE claude_skills SET instructions = ${text(instructions)} WHERE name = '${name}' AND auto = 1;`);
  } else {
    const apps = appList(input.apps);
    const widen = Buffer.byteLength(instructions) > TEXT_BYTES ? 'ALTER TABLE claude_skills MODIFY instructions MEDIUMTEXT NOT NULL; ' : '';
    await run(host, databases, `${widen}INSERT INTO claude_skills (name, instructions, apps, approved_by) VALUES ('${name}', ${text(instructions)}, '${apps}', ${text(user)}) ON DUPLICATE KEY UPDATE instructions = VALUES(instructions), apps = VALUES(apps), approved_by = VALUES(approved_by);`);
  }
  return name;
}

/** Switch self-learning on for one app: an empty notes row. Deleting the row switches it off. */
async function learn(host, databases, app, user) {
  if (!APP_RE.test(String(app || ''))) throw httpError(400, 'Choose an app');
  const name = `auto-${app}`;
  await run(host, databases, `INSERT IGNORE INTO claude_skills (name, instructions, apps, auto, approved_by) VALUES ('${name}', '', '${app}', 1, ${text(user)});`);
  return name;
}

async function remove(host, databases, name) {
  const n = checkName(name);
  await run(host, databases, `DELETE FROM claude_skills WHERE name = '${n}';`);
  return n;
}

function draftPrompt(input) {
  const wanted = String(input.wanted || '').trim();
  const current = String(input.current || '').trim();
  if (!wanted || wanted.length > 15000 || wanted.includes('\0') || current.includes('\0')) throw httpError(400, 'Describe what the skill should do (up to 15,000 characters)');
  return `Write reusable instructions (a skill) that a writing assistant will follow on later requests. Reply with the instructions only, under 3000 characters.\n\nWhat the owner wants, with any examples or corrections:\n${wanted}${current ? `\n\nImprove this current version:\n${current}` : ''}`;
}

module.exports = { list, save, learn, remove, draftPrompt };
