#!/usr/bin/env node
/**
 * 打发布包：把 dist/ 打进一个可直接安装的插件 zip。
 *
 *   node scripts/package-release.mjs
 *
 * 宿主自带安装器要求 zip 内第一级目录下有 manifest.json（见宿主 extensionManager.installPluginFromZip），
 * 所以包内所有条目都带 `<plugin_id>/` 前缀，条目名一律用正斜杠。
 *
 * 输出：release/<plugin_id>-<version>[-<version_name 后缀>].zip，并打印字节数与 SHA-256。
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const OUT_DIR = path.join(ROOT, 'release');
const MANIFEST = path.join(ROOT, 'src', 'manifest.json');

/** CRC-32（IEEE 802.3）查表 */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** 写 ZIP（deflate 压缩，无 zip64） */
function buildZip(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;

  for (const entry of entries) {
    const data = fs.readFileSync(entry.abs);
    const deflated = zlib.deflateRawSync(data, { level: 9 });
    const useDeflate = deflated.length < data.length;
    const payload = useDeflate ? deflated : data;
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const crc = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); // local file header
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // flag: UTF-8 names
    local.writeUInt16LE(useDeflate ? 8 : 0, 8); // method
    local.writeUInt16LE(0, 10); // time
    local.writeUInt16LE(0x21, 12); // date (1980-01-01)
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);

    chunks.push(local, nameBuf, payload);

    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0); // central directory header
    dir.writeUInt16LE(20, 4); // version made by
    dir.writeUInt16LE(20, 6); // version needed
    dir.writeUInt16LE(0x0800, 8); // flag
    dir.writeUInt16LE(useDeflate ? 8 : 0, 10);
    dir.writeUInt16LE(0, 12);
    dir.writeUInt16LE(0x21, 14);
    dir.writeUInt32LE(crc, 16);
    dir.writeUInt32LE(payload.length, 20);
    dir.writeUInt32LE(data.length, 24);
    dir.writeUInt16LE(nameBuf.length, 28);
    dir.writeUInt16LE(0, 30);
    dir.writeUInt16LE(0, 32);
    dir.writeUInt16LE(0, 34);
    dir.writeUInt16LE(0, 36);
    dir.writeUInt32LE(0, 38);
    dir.writeUInt32LE(offset, 42);

    central.push(dir, nameBuf);
    offset += local.length + nameBuf.length + payload.length;
  }

  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);

  return Buffer.concat([...chunks, centralBuf, end]);
}

function walk(dir, base = '') {
  const out = [];
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = base ? `${base}/${item.name}` : item.name;
    if (item.isDirectory()) out.push(...walk(path.join(dir, item.name), rel));
    else out.push({ abs: path.join(dir, item.name), rel });
  }
  return out;
}

const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
const pluginId = manifest.plugin_id || path.basename(ROOT);
const suffix = typeof manifest.version_name === 'string' ? `-${manifest.version_name.replace(/^\d+\.\d+\.\d+-?/, '')}` : '';
const displayVersion = typeof manifest.version_name === 'string' ? manifest.version_name : manifest.version;
const zipName = `${pluginId}-${displayVersion}.zip`;
const zipPath = path.join(OUT_DIR, zipName);

if (!fs.existsSync(DIST) || !fs.existsSync(path.join(DIST, 'manifest.json'))) {
  console.error('[package] dist/ 里没有 manifest.json：请先运行 `node build.mjs --prod`');
  process.exit(1);
}

const files = walk(DIST)
  .filter((item) => !item.rel.endsWith('.map'))
  .sort((a, b) => (a.rel < b.rel ? -1 : 1));

const entries = files.map((item) => ({ abs: item.abs, name: `${pluginId}/${item.rel}` }));
const zip = buildZip(entries);

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(zipPath, zip);

const sha = createHash('sha256').update(zip).digest('hex');
const kb = (zip.length / 1024).toFixed(1);
console.log(`[package] ${path.relative(ROOT, zipPath)}  ${zip.length} B (${kb} KB)  ${entries.length} entries`);
console.log(`[package] sha256 ${sha}`);
void suffix;

