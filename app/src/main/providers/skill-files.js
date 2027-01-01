'use strict';

// Reading command and skill folders for the menus: names and one-line
// descriptions only. Every read is best effort, because a folder that is gone or
// a file that will not parse is a row that is not offered, never a broken menu.

const fsp = require('node:fs/promises');
const path = require('node:path');

async function readDir(dir) {
  try {
    return await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

// A folder, or (for a home the user owns) a link to one: on Windows a skills
// folder is often full of junctions, which list as links. A project's own links
// are not followed, because whoever wrote the repository chose where they point.
async function isFolder(dir, entry, { followLinks = false } = {}) {
  if (entry.isDirectory()) return true;
  if (!followLinks || !entry.isSymbolicLink()) return false;
  try { return (await fsp.stat(path.join(dir, entry.name))).isDirectory(); } catch { return false; }
}

// One field of the leading `---` block. A YAML block scalar (`description: >`)
// carries its text on the indented lines after it.
function field(lines, name) {
  const key = new RegExp(`^${name}\\s*:`, 'i');
  const at = lines.findIndex((line) => key.test(line));
  if (at < 0) return null;
  let value = lines[at].replace(key, '').trim();
  if (/^[>|][+-]?$/.test(value)) {
    const block = [];
    for (const line of lines.slice(at + 1)) {
      if (line.trim() && !/^\s/.test(line)) break;
      block.push(line.trim());
    }
    value = block.filter(Boolean).join(' ');
  }
  return value.replace(/^['"]|['"]$/g, '') || null;
}

// { name, description, hidden } from a markdown file's frontmatter, or null when there is
// no such file. `hidden` is agy's `disable-slash-command: true`: a skill its menu leaves out. The files are small, so the whole one is read once.
async function readFrontmatter(file) {
  let raw;
  try {
    raw = await fsp.readFile(file, 'utf8');
  } catch {
    return null;
  }
  const fence = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  const lines = (fence ? fence[1] : raw.slice(0, 600)).split(/\r?\n/);
  const description = field(lines, 'description');
  return { name: field(lines, 'name'), description: description ? clip(description, 160) : null, hidden: /^true$/i.test(field(lines, 'disable-slash-command') || '') };
}

function clip(value, max) {
  const text = String(value || '');
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

module.exports = { readDir, isFolder, readFrontmatter };
