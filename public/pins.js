'use strict';
/* Pinned files and folders on the Files page: groups of items, keyed by REAL server paths (so a pin survives a change of the
   file manager root). Pure functions, no DOM: used by the page and by the server (to validate what is stored) and unit-tested.
   A groups value is: [{ name, items: [{ path, type: 'dir' | 'file', label }] }] */

const PIN_DEFAULT_GROUP = 'Pinned';
const PIN_LIMITS = { groups: 20, itemsPerGroup: 100, name: 40, label: 60, path: 512 };

const cloneGroups = (g) => g.map((x) => ({ name: x.name, items: x.items.map((i) => ({ ...i })) }));
const baseName = (p) => { const t = String(p).replace(/\/+$/, ''); return t.slice(t.lastIndexOf('/') + 1) || '/'; };

function pinsHas(groups, path) { return groups.some((g) => g.items.some((i) => i.path === path)); }
function pinsFind(groups, path) { for (const g of groups) { const i = g.items.find((x) => x.path === path); if (i) return { group: g.name, item: i }; } return null; }
function pinsCount(groups) { return groups.reduce((n, g) => n + g.items.length, 0); }

/** Pin `item` into a group (created when missing). Pinning something already pinned moves it. */
function pinsAdd(groups, groupName, item) {
  const out = pinsRemove(groups, item.path);
  const name = String(groupName || PIN_DEFAULT_GROUP).trim() || PIN_DEFAULT_GROUP;
  let g = out.find((x) => x.name === name);
  if (!g) { g = { name, items: [] }; out.push(g); }
  g.items.push({ path: item.path, type: item.type === 'dir' ? 'dir' : 'file', label: item.label || '' });
  return out;
}

function pinsRemove(groups, path) {
  return cloneGroups(groups).map((g) => ({ name: g.name, items: g.items.filter((i) => i.path !== path) }));
}

/** Move a pin to another group, before `beforePath` (or to the end). */
function pinsMove(groups, path, toGroup, beforePath) {
  const found = pinsFind(groups, path);
  if (!found || !groups.some((g) => g.name === toGroup)) return cloneGroups(groups);
  const out = pinsRemove(groups, path);
  const g = out.find((x) => x.name === toGroup);
  const at = beforePath ? g.items.findIndex((i) => i.path === beforePath) : -1;
  g.items.splice(at < 0 ? g.items.length : at, 0, { ...found.item });
  return out;
}

function pinsAddGroup(groups, name) {
  const n = String(name || '').trim();
  if (!n) throw new Error('Give the group a name');
  if (groups.some((g) => g.name.toLowerCase() === n.toLowerCase())) throw new Error(`There is already a group called “${n}”`);
  return [...cloneGroups(groups), { name: n, items: [] }];
}

function pinsRenameGroup(groups, from, to) {
  const n = String(to || '').trim();
  if (!n) throw new Error('Give the group a name');
  if (n.toLowerCase() !== from.toLowerCase() && groups.some((g) => g.name.toLowerCase() === n.toLowerCase())) throw new Error(`There is already a group called “${n}”`);
  return cloneGroups(groups).map((g) => (g.name === from ? { ...g, name: n } : g));
}

function pinsDeleteGroup(groups, name) { return cloneGroups(groups).filter((g) => g.name !== name); }

function pinsRenameItem(groups, path, label) {
  return cloneGroups(groups).map((g) => ({ name: g.name, items: g.items.map((i) => (i.path === path ? { ...i, label: String(label || '').trim() } : i)) }));
}

/** What a pin is called: its own label, else the file or folder name. */
const pinTitle = (item) => item.label || baseName(item.path);

/** Check and clean what the client sends before it is stored. Throws an Error with a message fit to show. */
function pinsValidate(input) {
  if (!Array.isArray(input)) throw new Error('groups must be a list');
  if (input.length > PIN_LIMITS.groups) throw new Error(`At most ${PIN_LIMITS.groups} groups`);
  const seenGroup = new Set(); const seenPath = new Set();
  return input.map((g) => {
    const name = String((g && g.name) || '').trim();
    if (!name || name.length > PIN_LIMITS.name || /[\0\r\n]/.test(name)) throw new Error(`A group name must be 1 to ${PIN_LIMITS.name} characters on one line`);
    if (seenGroup.has(name.toLowerCase())) throw new Error(`Two groups are called “${name}”`);
    seenGroup.add(name.toLowerCase());
    const items = Array.isArray(g.items) ? g.items : [];
    if (items.length > PIN_LIMITS.itemsPerGroup) throw new Error(`At most ${PIN_LIMITS.itemsPerGroup} pins per group`);
    return {
      name,
      items: items.map((i) => {
        const path = String((i && i.path) || '');
        if (!path.startsWith('/') || path.length > PIN_LIMITS.path || /[\0\r\n]/.test(path) || path.split('/').includes('..')) throw new Error('A pinned path must be an absolute path');
        if (seenPath.has(path)) throw new Error(`${path} is pinned twice`);
        seenPath.add(path);
        const label = String((i && i.label) || '').trim();
        if (label.length > PIN_LIMITS.label || /[\0\r\n]/.test(label)) throw new Error(`A label can be at most ${PIN_LIMITS.label} characters on one line`);
        return { path: path.length > 1 ? path.replace(/\/+$/, '') : path, type: i.type === 'dir' ? 'dir' : 'file', label };
      }),
    };
  });
}

if (typeof module !== 'undefined') module.exports = { PIN_DEFAULT_GROUP, PIN_LIMITS, pinsHas, pinsFind, pinsCount, pinsAdd, pinsRemove, pinsMove, pinsAddGroup, pinsRenameGroup, pinsDeleteGroup, pinsRenameItem, pinTitle, pinsValidate, baseName };
