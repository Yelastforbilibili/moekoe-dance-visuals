// 构建脚本：esbuild 打包 → dist/（两个 content script 入口 + manifest）
// 用法：
//   node build.mjs            开发构建（含 sourcemap、__DEV__ = true）
//   node build.mjs --prod     生产构建（minify、无 sourcemap、__DEV__ = false）
//   node build.mjs --deploy   构建后同步到宿主扩展目录（两份 userData 都要放）
import { build } from 'esbuild';
import { readFile, rm, mkdir, writeFile, cp, stat } from 'node:fs/promises';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import os from 'node:os';

const here = dirname(fileURLToPath(import.meta.url));
const distDir = join(here, 'dist');
const srcManifest = join(here, 'src', 'manifest.json');

const args = new Set(process.argv.slice(2));
const isProd = args.has('--prod');
const shouldDeploy = args.has('--deploy');

/** 产物体积上限：正式包 2.6MB（docs/07-实施计划.md §7 预算；含 Mineradio 逐字移植包 2.4MB） */
const SIZE_BUDGET_PROD_BYTES = 2600 * 1024;
const SIZE_WARN_DEV_BYTES = 4 * 1024 * 1024;

/** 运行时素材：移植层要通过 chrome-extension:// 取的文件（manifest 里必须同步声明 WAR） */
const RUNTIME_ASSETS = [
  { from: join(here, 'vendor', 'mineradio', 'vendor', 'music-tempo.min.js'), to: 'vendor/music-tempo.min.js' },
  // 插件图标：manifest.icons 指向包根（只放 128，宿主会自行缩放）；
  // 市场索引会取 icons 的第一个值拼成 public/<文件名>，所以仓库里必须有 public/icon.png。
  { from: join(here, 'src', 'assets', 'icons', 'icon.png'), to: 'icon.png' },
  {
    from: join(here, 'vendor', 'mineradio', 'assets', 'skull-decimation-points.bin'),
    to: 'assets/skull-decimation-points.dat'
  },
  {
    // Sonic Workshop 桥页面（preset 8 的 iframe 源）连同它自己的 assets 一起搬。
    // 原版是 public/vendor/sonic-workshop/，iframe 里用相对路径引自己的 module 脚本，
    // 所以整目录原样落盘，由 manifest 的 web_accessible_resources 暴露给宿主页面。
    from: join(here, 'vendor', 'mineradio', 'vendor', 'sonic-workshop'),
    to: 'vendor/sonic-workshop'
  }
];

/** Mineradio 移植包：由 scripts/build-mineradio.mjs 生成，追加到 MAIN world 入口末尾 */
const MINERADIO_BUNDLE = join(here, 'build', 'mineradio-bundle.js');
const MINERADIO_META = join(here, 'build', 'mineradio-bundle.meta.json');

const ENTRIES = [
  { in: join(here, 'src', 'content', 'isolated.ts'), out: 'content-isolated.js' },
  { in: join(here, 'src', 'content', 'main.ts'), out: 'content-main.js' }
];

const log = (msg) => console.log(`[build] ${msg}`);

async function cleanDist() {
  await rm(distDir, { recursive: true, force: true });
  await mkdir(distDir, { recursive: true });
}

/**
 * 把 Mineradio 逐字移植包写成**独立的 content script**：`dist/content-port.js`。
 *
 * 为什么不追加到 content-main.js 末尾（这里踩过两次坑）：
 *   1. esbuild 的 IIFE 产物第 2 行就是 `"use strict"`，而严格模式是「整段脚本一次判定」——
 *      追加进去的 62 个模块全部变成严格模式：原版靠隐式全局赋值的地方会抛 ReferenceError，
 *      gsap 的 UMD 头 `(t = t || self).window = t.window || {}` 也会直接 TypeError。
 *   2. 独立文件 = 独立脚本，没有 `"use strict"` 前缀，行为与原版内联 script 一致。
 * 它不需要 esbuild 处理：62 个模块是「拼接后共享一个词法作用域」的全局脚本，打包会改写语义。
 */
async function writePortBundle() {
  let bundleSource;
  try {
    bundleSource = await readFile(MINERADIO_BUNDLE, 'utf8');
  } catch {
    throw new Error(
      `缺少 build/mineradio-bundle.js —— 先运行 node scripts/build-mineradio.mjs（依赖 vendor/mineradio/）`
    );
  }
  const meta = JSON.parse(await readFile(MINERADIO_META, 'utf8'));
  const header =
    `/* 舞动视觉（wudong-visuals）— Mineradio 逐字移植包（GPL-3.0，见 NOTICE.md）\n` +
    ` * ${meta.modules} 模块 / ${(meta.bytes / 1024).toFixed(0)} KB / sha256 ${String(meta.sha256).slice(0, 16)}\n` +
    ` * patch: ${meta.patchHits.map((h) => h.id).join(' + ')}\n` +
    ` * 注意：本文件必须保持 sloppy mode（不要加 "use strict"）。\n */\n`;
  const outfile = join(distDir, 'content-port.js');
  await writeFile(outfile, header + bundleSource + '\n', 'utf8');
  const { size } = await stat(outfile);
  const gzipBytes = gzipSync(await readFile(outfile)).byteLength;
  log(`content-port.js  ${(size / 1024).toFixed(1)} KB  gzip ${(gzipBytes / 1024).toFixed(1)} KB`);
}

async function bundle() {
  const pkg = JSON.parse(await readFile(join(here, 'package.json'), 'utf8'));
  const banner = `/* ${pkg.name} v${pkg.version} — ${isProd ? 'prod' : 'dev'} build */`;

  for (const entry of ENTRIES) {
    const started = Date.now();
    await build({
      entryPoints: [entry.in],
      outfile: join(distDir, entry.out),
      bundle: true,
      format: 'iife',
      platform: 'browser',
      target: ['chrome120'],
      charset: 'utf8',
      minify: isProd,
      // 开发用外置 sourcemap：内联 base64 会把产物体积虚增数倍，干扰体积预算
      sourcemap: isProd ? false : 'external',
      legalComments: isProd ? 'none' : 'inline',
      banner: { js: banner },
      define: { __DEV__: isProd ? 'false' : 'true', __VERSION__: JSON.stringify(pkg.version) },
      logLevel: 'warning'
    });
    const outfile = join(distDir, entry.out);
    const { size } = await stat(outfile);
    const source = await readFile(outfile);
    const gzipBytes = gzipSync(source).byteLength;
    log(
      `${entry.out}  ${(size / 1024).toFixed(1)} KB  gzip ${(gzipBytes / 1024).toFixed(1)} KB  (${Date.now() - started}ms)`
    );
    if (isProd) {
      if (size > SIZE_BUDGET_PROD_BYTES) {
        throw new Error(`${entry.out} 超出体积预算 ${SIZE_BUDGET_PROD_BYTES} B（实际 ${size} B）`);
      }
    } else if (size > SIZE_WARN_DEV_BYTES) {
      log(`警告：${entry.out} 开发包 ${(size / 1024).toFixed(1)} KB 已偏大（不影响正式包）`);
    }
  }
}

/** 拷贝运行时素材（WAR 资源）；缺任何一个都直接失败，免得运行期才 404 */
async function copyRuntimeAssets() {
  for (const asset of RUNTIME_ASSETS) {
    const target = join(distDir, asset.to);
    await mkdir(dirname(target), { recursive: true });
    await cp(asset.from, target, { recursive: true });
    const { size } = await stat(target);
    log(`asset ${asset.to}  ${(size / 1024).toFixed(1)} KB`);
  }
}

async function writeManifest() {  const pkg = JSON.parse(await readFile(join(here, 'package.json'), 'utf8'));
  const raw = await readFile(srcManifest, 'utf8');
  const manifest = JSON.parse(raw);
  manifest.version = pkg.version;
  await writeFile(join(distDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  log(`manifest.json  ${manifest.name} v${manifest.version}`);
  return manifest;
}

/** 宿主可能使用两个 userData 目录名，两个都要部署 */
function extensionTargets(pluginId) {
  const appData = process.env.APPDATA;
  if (!appData) throw new Error('APPDATA 未定义，无法定位宿主扩展目录');
  return ['moekoemusic', 'MoeKoeMusic'].map((dir) => join(appData, dir, 'extensions', pluginId));
}

async function deploy(manifest) {
  const pluginId = manifest.plugin_id;
  if (typeof pluginId !== 'string' || pluginId === '') {
    throw new Error('manifest.plugin_id 缺失，无法部署');
  }
  const entries = await readFileSafeDirs();
  for (const target of extensionTargets(pluginId)) {
    await rm(target, { recursive: true, force: true });
    await mkdir(target, { recursive: true });
    for (const file of entries) {
      await cp(join(distDir, file), join(target, file), { recursive: true });
    }
    log(`deployed → ${target}`);
  }
}

async function readFileSafeDirs() {
  const { readdir } = await import('node:fs/promises');
  const names = await readdir(distDir);
  return names.filter((n) => !n.endsWith('.map'));
}

async function main() {
  await cleanDist();
  await bundle();
  await writePortBundle();
  await copyRuntimeAssets();
  const manifest = await writeManifest();
  if (shouldDeploy) await deploy(manifest);
  log(`done (${isProd ? 'prod' : 'dev'}${shouldDeploy ? ' + deploy' : ''})`);
}

main().catch((err) => {
  console.error(`[build] FAILED: ${err instanceof Error ? err.stack : String(err)}`);
  process.exitCode = 1;
});
