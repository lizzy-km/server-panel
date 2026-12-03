'use strict';
/* What is (not) covered by a backup job. Pure functions (no DOM) so they can be unit-tested. */

/** jobs: [{name, sources:[{type:'db',engine,name}|{type:'app',appId}|{type:'path',path}], last:{status}|null}]
    databases: [{engine, name}]   apps: [{id, name}]
    -> { dbs: [{engine, name, jobs:[names], ok}], apps: [{id, name, jobs, ok}] } where ok is true when every covering job's last run succeeded,
       false when one failed, and null when none has run yet. */
function backupCoverage(jobs, databases, apps) {
  const cover = (match) => {
    const hit = (jobs || []).filter((j) => (j.sources || []).some(match));
    const ran = hit.filter((j) => j.last);
    return { jobs: hit.map((j) => j.name), ok: !hit.length || !ran.length ? null : ran.every((j) => j.last.status === 'ok') };
  };
  return {
    dbs: (databases || []).map((d) => ({ engine: d.engine, name: d.name, ...cover((s) => s.type === 'db' && s.engine === d.engine && s.name === d.name) })),
    apps: (apps || []).map((a) => ({ id: a.id, name: a.name, ...cover((s) => s.type === 'app' && s.appId === a.id) })),
  };
}

if (typeof module !== 'undefined') module.exports = { backupCoverage };
