// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 RDR Digital - https://github.com/RDRdigitalFloripa/rdrlocalserver
'use strict';
/** Catálogo e instalação dos componentes (Caddy, PHP, MariaDB, PostgreSQL, Redis, Mailpit, Composer). */
const fs = require('fs');
const path = require('path');
const core = require('./core');
const { P, IS_WIN, cfg, save, log, exists, isDir, fwd, X, download, unzip, getJson, get, findFile } = core;

const dir = (id) => path.join(P.bin, id);
// o pgvector é uma extensão: não tem pasta própria, a versão fica dentro da pasta do PostgreSQL
const verFile = (id) => (id === 'pgvector' ? path.join(dir('postgres'), '.pgvector') : path.join(dir(id), '.version'));
const version = (id) => { try { return fs.readFileSync(verFile(id), 'utf8').trim(); } catch (_) { return ''; } };
const setVersion = (id, v) => fs.writeFileSync(verFile(id), v);

function first(...candidates) { return candidates.find((c) => exists(c)) || candidates[0]; }

// ---------- executáveis ----------
const bins = {
  caddy: () => path.join(dir('caddy'), X('caddy')),
  mariadbd: () => first(path.join(dir('mariadb'), 'bin', X('mariadbd')), path.join(dir('mariadb'), 'bin', X('mysqld'))),
  mariadbCli: () => first(path.join(dir('mariadb'), 'bin', X('mariadb')), path.join(dir('mariadb'), 'bin', X('mysql'))),
  mariadbAdmin: () => first(path.join(dir('mariadb'), 'bin', X('mariadb-admin')), path.join(dir('mariadb'), 'bin', X('mysqladmin'))),
  mariadbInstallDb: () => first(path.join(dir('mariadb'), 'bin', X('mariadb-install-db')), path.join(dir('mariadb'), 'bin', X('mysql_install_db'))),
  pg: (n) => path.join(dir('postgres'), 'bin', X(n)),
  redisServer: () => findFile(dir('redis'), X('redis-server')) || path.join(dir('redis'), X('redis-server')),
  redisCli: () => findFile(dir('redis'), X('redis-cli')) || path.join(dir('redis'), X('redis-cli')),
  mailpit: () => path.join(dir('mailpit'), X('mailpit')),
  cloudflared: () => path.join(dir('cloudflared'), X('cloudflared')),
  meilisearch: () => path.join(dir('meilisearch'), X('meilisearch')),
  rclone: () => path.join(dir('rclone'), X('rclone')),
  tailwind: () => path.join(dir('tailwindcss'), X('tailwindcss')),
  git: () => { const m = path.join(dir('git'), 'cmd', X('git')); return exists(m) ? m : 'git'; },
  phpDir: (v) => path.join(P.bin, `php-${v}`),
  phpCgi: (v) => path.join(P.bin, `php-${v}`, X('php-cgi')),
  phpCli: (v) => path.join(P.bin, `php-${v}`, X('php')),
  composerPhar: () => path.join(dir('composer'), 'composer.phar'),
  cacert: () => path.join(P.bin, 'cacert.pem'),
  mariadbDump: () => first(path.join(dir('mariadb'), 'bin', X('mariadb-dump')), path.join(dir('mariadb'), 'bin', X('mysqldump'))),
  adminerFile: () => path.join(dir('adminer'), 'adminer.php'),
  pmaIndex: () => path.join(dir('phpmyadmin'), 'index.php'),
};

function phpInstalled() {
  try {
    return fs.readdirSync(P.bin).map((n) => (n.match(/^php-(\d+\.\d+)$/) || [])[1])
      .filter((v) => v && exists(bins.phpCgi(v)))
      .sort((a, b) => parseFloat(b) - parseFloat(a));
  } catch (_) { return []; }
}
const phpDefault = () => (phpInstalled().includes(cfg.phpDefault) ? cfg.phpDefault : phpInstalled()[0] || '');

const isInstalled = {
  caddy: () => exists(bins.caddy()),
  mariadb: () => exists(bins.mariadbd()),
  postgres: () => exists(bins.pg('postgres')),
  pgvector: () => exists(pgvectorPaths().dll) && exists(pgvectorPaths().control),
  redis: () => exists(bins.redisServer()),
  mailpit: () => exists(bins.mailpit()),
  cloudflared: () => exists(bins.cloudflared()),
  meilisearch: () => exists(bins.meilisearch()),
  rclone: () => exists(bins.rclone()),
  tailwindcss: () => exists(bins.tailwind()) && !exists(twMarker()), // baixado mas bloqueado pelo Windows não conta como instalado
  git: () => exists(path.join(dir('git'), 'cmd', X('git'))),
  composer: () => exists(bins.composerPhar()),
  adminer: () => exists(bins.adminerFile()),
  phpmyadmin: () => exists(bins.pmaIndex()),
};

// ---------- instaladores ----------
function needWindows() {
  if (!IS_WIN) throw new Error('A instalação automática funciona só no Windows. Em outros sistemas, coloque os binários em bin/<componente>.');
}
const tmp = (name) => path.join(P.bin, name);

async function githubAsset(repo, re, pref) {
  const rel = await getJson(`https://api.github.com/repos/${repo}/releases/latest`);
  const list = rel.assets.filter((a) => re.test(a.name));
  const asset = (pref && list.find((a) => pref.test(a.name))) || list[0];
  if (!asset) throw new Error(`Arquivo para Windows não encontrado em ${repo}`);
  return { url: asset.browser_download_url, tag: rel.tag_name };
}

let phpReleases = null;
async function githubLatestTag(repo) {
  const rel = await getJson(`https://api.github.com/repos/${repo}/releases/latest`);
  if (!rel.tag_name) throw new Error('sem resposta do GitHub');
  return rel.tag_name;
}
async function latestPhpReleases() { phpReleases = null; return phpReleaseList(); }

async function installCaddy(jl) {
  const a = await githubAsset('caddyserver/caddy', /windows_amd64\.zip$/);
  jl(`Baixando Caddy ${a.tag}...`);
  await download(a.url, tmp('caddy.zip'), jl);
  await unzip(tmp('caddy.zip'), dir('caddy')); fs.unlinkSync(tmp('caddy.zip'));
  setVersion('caddy', a.tag.replace(/^v/, ''));
}

async function phpReleaseList() {
  if (!phpReleases) phpReleases = await getJson('https://windows.php.net/downloads/releases/releases.json');
  return phpReleases;
}
async function phpAvailable() {
  const rels = await phpReleaseList();
  return Object.keys(rels).sort((a, b) => parseFloat(b) - parseFloat(a))
    .filter((k) => Object.keys(rels[k]).some((x) => /^nts-vs\d+-x64$/.test(x)))
    .map((k) => ({ branch: k, version: rels[k].version }));
}

async function ensureCacert(jl) {
  if (exists(bins.cacert())) return;
  jl('Baixando certificados raiz (cacert.pem)...');
  fs.writeFileSync(bins.cacert(), await get('https://curl.se/ca/cacert.pem'));
}

const WANTED_EXT = ['curl', 'fileinfo', 'gd', 'intl', 'mbstring', 'exif', 'mysqli', 'openssl', 'pdo_mysql', 'pdo_pgsql', 'pgsql', 'pdo_sqlite', 'sqlite3', 'sodium', 'zip', 'bcmath', 'soap', 'sockets', 'ftp', 'gmp'];

/** Garante extensões comuns ligadas (MySQL, PostgreSQL, etc.) e o sendmail apontando para o Mailpit. Idempotente. */
function ensurePhpIni(v) {
  const dirV = bins.phpDir(v); const f = path.join(dirV, 'php.ini');
  let ini;
  try { ini = fs.readFileSync(f, 'utf8'); } catch (_) {
    const dev = path.join(dirV, 'php.ini-development'); if (!exists(dev)) return false;
    ini = fs.readFileSync(dev, 'utf8');
  }
  const orig = ini;
  ini = ini.replace(/^;\s*extension_dir\s*=\s*"ext"/m, 'extension_dir = "ext"');
  const userOff = (cfg.phpOff && cfg.phpOff[v]) || [];
  for (const e of WANTED_EXT) {
    if (userOff.includes(e)) continue;
    if (!exists(path.join(dirV, 'ext', `php_${e}.dll`))) continue;
    if (new RegExp(`^\\s*extension\\s*=\\s*(php_)?${e}(\\.dll)?\\s*$`, 'm').test(ini)) continue;
    const off = new RegExp(`^;\\s*extension\\s*=\\s*${e}\\s*$`, 'm');
    ini = off.test(ini) ? ini.replace(off, `extension=${e}`) : ini.replace(/\s*$/, `\nextension=${e}\n`);
  }
  if (isInstalled.mailpit()) {
    const line = `sendmail_path = "${fwd(bins.mailpit())} sendmail --smtp-addr 127.0.0.1:${cfg.ports.mailpitSmtp}"`;
    ini = /^;?\s*sendmail_path\s*=.*$/m.test(ini) ? ini.replace(/^;?\s*sendmail_path\s*=.*$/m, line) : ini.replace(/\s*$/, `\n${line}\n`);
  }
  if (ini !== orig) { fs.writeFileSync(f, ini); log(`php.ini do PHP ${v} atualizado (extensões/sendmail).`); }
  return true;
}
const ensureAllPhpIni = () => phpInstalled().forEach((v) => { try { ensurePhpIni(v); } catch (_) { /* ok */ } });

async function installPhp(jl, branch) {
  const rels = await phpReleaseList();
  const entry = rels[branch];
  if (!entry) throw new Error(`PHP ${branch} indisponível para Windows`);
  const key = Object.keys(entry).find((k) => /^nts-vs\d+-x64$/.test(k));
  jl(`Baixando PHP ${entry.version} (NTS x64)...`);
  await download('https://windows.php.net/downloads/releases/' + entry[key].zip.path, tmp(`php-${branch}.zip`), jl);
  await unzip(tmp(`php-${branch}.zip`), bins.phpDir(branch)); fs.unlinkSync(tmp(`php-${branch}.zip`));
  await ensureCacert(jl);

  const ca = fwd(bins.cacert());
  let ini = fs.readFileSync(path.join(bins.phpDir(branch), 'php.ini-development'), 'utf8');
  ini = ini.replace(/^;\s*extension_dir\s*=\s*"ext"/m, 'extension_dir = "ext"');
  for (const e of ['curl', 'fileinfo', 'gd', 'intl', 'mbstring', 'exif', 'mysqli', 'openssl', 'pdo_mysql', 'pdo_pgsql', 'pgsql', 'pdo_sqlite', 'sqlite3', 'sodium', 'zip', 'bcmath', 'soap', 'sockets', 'ftp', 'gmp']) {
    ini = ini.replace(new RegExp(`^;\\s*extension=${e}\\s*$`, 'm'), `extension=${e}`);
  }
  ini = ini.replace(/^;?\s*curl\.cainfo\s*=.*$/m, `curl.cainfo = "${ca}"`)
    .replace(/^;?\s*openssl\.cafile\s*=.*$/m, `openssl.cafile = "${ca}"`)
    .replace(/^memory_limit\s*=.*$/m, 'memory_limit = 512M')
    .replace(/^upload_max_filesize\s*=.*$/m, 'upload_max_filesize = 128M')
    .replace(/^post_max_size\s*=.*$/m, 'post_max_size = 128M')
    .replace(/^max_execution_time\s*=.*$/m, 'max_execution_time = 120')
    .replace(/^;?\s*date\.timezone\s*=.*$/m, 'date.timezone = America/Sao_Paulo');
  ini += `\n; --- RDR Local ---\nmail.add_x_header = Off\nopcache.enable_cli = 0\n`;
  fs.writeFileSync(path.join(bins.phpDir(branch), 'php.ini'), ini);
  ensurePhpIni(branch);
  setVersion(`php-${branch}`, entry.version);
  if (!cfg.phpPorts[branch]) cfg.phpPorts[branch] = 9100 + 10 * Object.keys(cfg.phpPorts).length;
  if (!cfg.phpDefault) cfg.phpDefault = branch;
  save();
  writeShims();
}

async function installMariadb(jl) {
  let v = process.env.RDR_MARIADB;
  if (!v) {
    jl('Descobrindo a versão LTS do MariaDB...');
    const idx = await getJson('https://downloads.mariadb.org/rest-api/mariadb/');
    const majors = (idx.major_releases || []).filter((m) => m.release_status === 'Stable');
    const lts = majors.find((m) => /long term/i.test(m.release_support_type || '')) || majors[0];
    if (!lts) throw new Error('Não foi possível descobrir a versão do MariaDB (defina RDR_MARIADB=11.4.5)');
    const rels = await getJson(`https://downloads.mariadb.org/rest-api/mariadb/${lts.release_id}/`);
    v = Object.keys(rels.releases || {}).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))[0];
  }
  jl(`Baixando MariaDB ${v}...`);
  await download(`https://archive.mariadb.org/mariadb-${v}/winx64-packages/mariadb-${v}-winx64.zip`, tmp('mariadb.zip'), jl);
  await unzip(tmp('mariadb.zip'), dir('mariadb')); fs.unlinkSync(tmp('mariadb.zip'));
  setVersion('mariadb', v);
}

async function installPostgres(jl) {
  const cands = process.env.RDR_PG ? [process.env.RDR_PG] : ['17.6-1', '17.5-2', '17.5-1', '17.4-1', '17.2-1', '16.10-1', '16.9-1', '16.8-1'];
  const hadVector = isInstalled.pgvector(); // a extração apaga a pasta inteira: o pgvector precisa voltar junto
  let lastErr; let done = false;
  for (const v of cands) {
    try {
      jl(`Tentando PostgreSQL ${v}...`);
      await download(`https://get.enterprisedb.com/postgresql/postgresql-${v}-windows-x64-binaries.zip`, tmp('pg.zip'), jl);
      await unzip(tmp('pg.zip'), dir('postgres')); fs.unlinkSync(tmp('pg.zip'));
      setVersion('postgres', v.replace(/-\d+$/, ''));
      done = true; break;
    } catch (e) { lastErr = e; jl(`  não disponível (${e.message.slice(0, 60)})`); try { fs.unlinkSync(tmp('pg.zip')); } catch (_) { /* ok */ } }
  }
  if (!done) throw new Error('Nenhuma versão do PostgreSQL baixou. Defina RDR_PG=17.5-1 com uma versão existente. ' + (lastErr ? lastErr.message : ''));
  if (hadVector) {
    jl('Reinstalando o pgvector (a pasta do PostgreSQL foi substituída)...');
    try { await installPgvector(jl); } catch (e) { jl(`⚠ O pgvector não voltou: ${e.message} Instale de novo em Componentes.`); }
  }
}

// ---------- pgvector (extensão do PostgreSQL) ----------
// O pgvector não publica binários para Windows. Quem compila é o workflow .github/workflows/pgvector.yml (installer/build-pgvector.ps1),
// a partir de uma tag fixada por commit, contra o MESMO zip da EDB que instalamos, e só depois de um teste real
// (CREATE EXTENSION vector + consulta + índice HNSW). O SHA-256 de cada zip fica AQUI, no código: é conferido antes de usar.
// Ao subir a versão: ajuste PGVECTOR_TAG/PGVECTOR_COMMIT/REVISAO no workflow, rode-o com "publicar" e cole os hashes abaixo.
const PGVECTOR = {
  version: '0.8.7', rev: 'r1',
  sha256: { 16: '0063ec4a76b5e979936faf45933bccc4253a9e233775e2c5f3b72c9348ca0a28', 17: '2b9d0523ad605ffae470aec8afa5ba6d808233660f0885b1c7d58b8939e51f86' }, // versão principal do PostgreSQL -> SHA-256 do zip (vazio = ainda não publicado)
};
const pgvectorFile = (major) => `pgvector-${PGVECTOR.version}-pg${major}-win-x64.zip`;
const pgvectorUrl = (major) => `https://github.com/RDRdigitalFloripa/rdrlocalserver/releases/download/pgvector-v${PGVECTOR.version}-${PGVECTOR.rev}/${pgvectorFile(major)}`;
function pgvectorPaths() {
  const pg = dir('postgres');
  return { dll: path.join(pg, 'lib', 'vector.dll'), control: path.join(pg, 'share', 'extension', 'vector.control'), ext: path.join(pg, 'share', 'extension'), lib: path.join(pg, 'lib') };
}
const pgMajor = () => parseInt(version('postgres'), 10) || 0;
function pgvectorHash(major) {
  const h = String(PGVECTOR.sha256[major] || '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(h)) throw new Error(`Não há pgvector pronto para o PostgreSQL ${major || '?'} nesta versão do RDR Local (há para ${Object.keys(PGVECTOR.sha256).filter((m) => PGVECTOR.sha256[m]).join(' e ') || 'nenhuma versão'}).`);
  return h;
}
const sha256File = (file) => new Promise((res, rej) => { const h = require('crypto').createHash('sha256'); fs.createReadStream(file).on('data', (d) => h.update(d)).on('end', () => res(h.digest('hex'))).on('error', rej); });

/** Confere o SHA-256 do zip contra o fixado no código e copia só os arquivos esperados para dentro do PostgreSQL instalado. */
async function pgvectorApply(zip, major, jl = () => {}) {
  const want = pgvectorHash(major);
  jl('Verificando a integridade (SHA-256)...');
  if ((await sha256File(zip)) !== want) throw new Error('SHA-256 do pgvector não confere: arquivo descartado.');
  const stage = path.join(P.bin, 'pgvector-tmp');
  try {
    await unzip(zip, stage);
    const to = pgvectorPaths();
    const sqls = exists(path.join(stage, 'share', 'extension')) ? fs.readdirSync(path.join(stage, 'share', 'extension')).filter((n) => /^vector--[\d.]+(--[\d.]+)?\.sql$/.test(n)) : [];
    const files = [
      [path.join(stage, 'lib', 'vector.dll'), path.join(to.lib, 'vector.dll')],
      [path.join(stage, 'share', 'extension', 'vector.control'), to.control],
      [path.join(stage, 'share', 'extension', 'pgvector-LICENSE.txt'), path.join(to.ext, 'pgvector-LICENSE.txt')],
      ...sqls.map((n) => [path.join(stage, 'share', 'extension', n), path.join(to.ext, n)]),
    ];
    if (!sqls.includes(`vector--${PGVECTOR.version}.sql`) || files.some(([from]) => !exists(from))) throw new Error('O pacote do pgvector veio incompleto: nada foi copiado.');
    fs.mkdirSync(to.lib, { recursive: true }); fs.mkdirSync(to.ext, { recursive: true });
    try { for (const [from, dest] of files) fs.copyFileSync(from, dest); } catch (e) {
      if (['EBUSY', 'EPERM', 'EACCES'].includes(e.code)) throw new Error('O Windows não deixou trocar o vector.dll (em uso). Pare o PostgreSQL em Serviços e tente de novo.');
      throw e;
    }
  } finally { fs.rmSync(stage, { recursive: true, force: true }); }
  setVersion('pgvector', `${PGVECTOR.version}-${PGVECTOR.rev}`);
}

async function installPgvector(jl) {
  if (!isInstalled.postgres()) throw new Error('Instale o PostgreSQL antes: o pgvector é uma extensão dele.');
  const major = pgMajor();
  pgvectorHash(major); // falha cedo, antes de baixar
  jl(`Baixando o pgvector ${PGVECTOR.version} para o PostgreSQL ${major}...`);
  const zip = tmp('pgvector.zip');
  try { await download(pgvectorUrl(major), zip, jl); await pgvectorApply(zip, major, jl); } finally { fs.rmSync(zip, { force: true }); }
  jl('pgvector instalado. Para usar, ative-o em cada banco (Bancos > Ativar pgvector, ou CREATE EXTENSION vector;). Não precisa reiniciar o PostgreSQL.');
}

async function installRedis(jl) {
  const a = await githubAsset('redis-windows/redis-windows', /x64.*\.zip$/i, /msys2/i);
  jl(`Baixando Redis ${a.tag}...`);
  await download(a.url, tmp('redis.zip'), jl);
  await unzip(tmp('redis.zip'), dir('redis')); fs.unlinkSync(tmp('redis.zip'));
  setVersion('redis', a.tag.replace(/^v/, ''));
}

async function installMailpit(jl) {
  const a = await githubAsset('axllent/mailpit', /mailpit-windows-amd64\.zip$/);
  jl(`Baixando Mailpit ${a.tag}...`);
  await download(a.url, tmp('mailpit.zip'), jl);
  await unzip(tmp('mailpit.zip'), dir('mailpit')); fs.unlinkSync(tmp('mailpit.zip'));
  setVersion('mailpit', a.tag.replace(/^v/, ''));
}

async function installCloudflared(jl) {
  const a = await githubAsset('cloudflare/cloudflared', /^cloudflared-windows-amd64\.exe$/);
  jl(`Baixando Cloudflared ${a.tag}...`);
  fs.mkdirSync(dir('cloudflared'), { recursive: true });
  await download(a.url, bins.cloudflared(), jl);
  setVersion('cloudflared', a.tag.replace(/^v/, ''));
}

async function installMeilisearch(jl) {
  const a = await githubAsset('meilisearch/meilisearch', /^meilisearch-windows-amd64(\.exe)?$/);
  jl(`Baixando Meilisearch ${a.tag}...`);
  fs.mkdirSync(dir('meilisearch'), { recursive: true });
  await download(a.url, bins.meilisearch(), jl);
  setVersion('meilisearch', a.tag.replace(/^v/, ''));
}

/** rclone (backup na nuvem): zip oficial de downloads.rclone.org, com SHA-256 conferido contra o SHA256SUMS da mesma versão. */
async function installRclone(jl) {
  const ver = (await get('https://downloads.rclone.org/version.txt')).toString('utf8').trim().replace(/^rclone\s+/, '');
  if (!/^v\d+\.\d+\.\d+$/.test(ver)) throw new Error('Não consegui descobrir a versão atual do rclone.');
  const name = `rclone-${ver}-windows-amd64.zip`;
  const sums = (await get(`https://downloads.rclone.org/${ver}/SHA256SUMS`)).toString('utf8');
  const m = new RegExp(`^([0-9a-f]{64})\\s+${name.replace(/\./g, '\\.')}\\s*$`, 'mi').exec(sums);
  if (!m) throw new Error('SHA-256 do rclone não encontrado na lista oficial.');
  jl(`Baixando rclone ${ver}...`);
  const zip = tmp('rclone.zip');
  await download(`https://downloads.rclone.org/${ver}/${name}`, zip, jl);
  try {
    jl('Verificando a integridade (SHA-256)...');
    const got = await new Promise((res, rej) => { const h = require('crypto').createHash('sha256'); fs.createReadStream(zip).on('data', (d) => h.update(d)).on('end', () => res(h.digest('hex'))).on('error', rej); });
    if (got.toLowerCase() !== m[1].toLowerCase()) throw new Error('SHA-256 do rclone não confere: download descartado.');
    await unzip(zip, dir('rclone'));
  } finally { fs.rmSync(zip, { force: true }); }
  if (!exists(bins.rclone())) throw new Error('Instalei, mas não achei o rclone.exe.');
  setVersion('rclone', ver.replace(/^v/, ''));
}

/** Git (MinGit, a versão enxuta oficial do Git for Windows), com SHA-256 conferido quando o GitHub informa. */
async function installGit(jl) {
  const rel = await getJson('https://api.github.com/repos/git-for-windows/git/releases/latest');
  const a = (rel.assets || []).find((x) => /^MinGit-[\d.]+-64-bit\.zip$/.test(x.name));
  if (!a) throw new Error('MinGit para Windows não encontrado no Git for Windows.');
  jl(`Baixando ${a.name}...`);
  const zip = tmp('mingit.zip');
  await download(a.browser_download_url, zip, jl);
  try {
    const m = /^sha256:([0-9a-f]{64})$/i.exec(a.digest || '');
    if (m) {
      jl('Verificando a integridade (SHA-256)...');
      const got = await new Promise((res, rej) => { const h = require('crypto').createHash('sha256'); fs.createReadStream(zip).on('data', (d) => h.update(d)).on('end', () => res(h.digest('hex'))).on('error', rej); });
      if (got.toLowerCase() !== m[1].toLowerCase()) throw new Error('SHA-256 do Git não confere: download descartado.');
    } else jl('O GitHub não informou o SHA-256 desta versão: pulando a conferência.');
    await unzip(zip, dir('git'));
  } finally { fs.rmSync(zip, { force: true }); }
  if (!exists(path.join(dir('git'), 'cmd', X('git')))) throw new Error('Instalei, mas não achei o git.exe.');
  setVersion('git', String(rel.tag_name || '').replace(/^v/, ''));
}

// ---------- Tailwind CSS (compilador independente, sem Node.js) ----------
// É um único .exe oficial da Tailwind Labs. Ficamos na série 4.x de propósito: os projetos que o RDR Local cria usam a sintaxe do v4
// (`@import "tailwindcss"`) e os parâmetros -i/-o/--watch dela; uma série nova só entra depois de revisarmos o scaffold.
const TAILWIND_ASSET = 'tailwindcss-windows-x64.exe';
const TAILWIND_TAG = /^v4\.\d+\.\d+$/;
const tagNums = (t) => String(t).replace(/^v/, '').split('.').map(Number);
const tagCmp = (a, b) => { const x = tagNums(a); const y = tagNums(b); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0); return 0; };

/** Escolhe, na lista de releases do GitHub, a 4.x mais nova (sem rascunho nem pré-lançamento) que tem o .exe do Windows. */
function tailwindPick(releases) {
  let best = null;
  for (const r of Array.isArray(releases) ? releases : []) {
    if (!r || r.draft || r.prerelease || !TAILWIND_TAG.test(String(r.tag_name))) continue;
    const assets = r.assets || [];
    const exe = assets.find((a) => a.name === TAILWIND_ASSET); if (!exe) continue;
    if (best && tagCmp(r.tag_name, best.tag) <= 0) continue;
    const sums = assets.find((a) => a.name === 'sha256sums.txt');
    const m = /^sha256:([0-9a-f]{64})$/i.exec(exe.digest || '');
    best = { tag: r.tag_name, url: exe.browser_download_url, sha256: m ? m[1].toLowerCase() : '', sumsUrl: sums ? sums.browser_download_url : '' };
  }
  return best;
}
/** SHA-256 esperado: o `digest` do GitHub e/ou o sha256sums.txt da release; se os dois existirem, têm de concordar. */
function tailwindHash(rel, sumsText) {
  const m = sumsText ? new RegExp(`^([0-9a-f]{64})\\s+\\*?(?:\\./)?${TAILWIND_ASSET.replace(/\./g, '\\.')}\\s*$`, 'mi').exec(sumsText) : null;
  const fromSums = m ? m[1].toLowerCase() : '';
  if (rel.sha256 && fromSums && rel.sha256 !== fromSums) throw new Error('O SHA-256 do Tailwind CSS difere entre o GitHub e o sha256sums.txt da release: nada foi instalado.');
  const h = rel.sha256 || fromSums;
  if (!h) throw new Error('Não achei o SHA-256 oficial do Tailwind CSS nesta release: nada foi instalado.');
  return h;
}

// ---- Windows barrando o .exe baixado (Defender, SmartScreen, Smart App Control) ----
// O arquivo já foi baixado e conferido por SHA-256; se o Windows não deixa executar, guardamos um marcador ao lado dele.
// Assim "Instalar" de novo (depois de liberar a pasta) só testa a execução, sem baixar 110 MB outra vez.
const TW_BLOCK = ['EPERM', 'EACCES', 'EBUSY'];
function twMarker() { return bins.tailwind() + '.bloqueado'; }
function twReadMarker() { try { return JSON.parse(fs.readFileSync(twMarker(), 'utf8')); } catch (_) { return null; } }
const twBlockedMessage = () => `O Windows bloqueou a execução do tailwindcss.exe (EPERM). Quase sempre é o antivírus (Microsoft Defender, Kaspersky, Avast, ESET, Bitdefender...), o SmartScreen ou o Smart App Control. `
  + `No seu antivírus, adicione a pasta ${dir('tailwindcss')} às exclusões (no Defender: Segurança do Windows > Proteção contra vírus e ameaças > Exclusões) e clique em Instalar de novo: `
  + `se o arquivo já baixado e conferido (SHA-256) ainda estiver lá, ele é reaproveitado, sem novo download. `
  + `Alguns antivírus apagam o arquivo (quarentena) pouco depois: se ele sumir, restaure-o da quarentena ou deixe baixar de novo, já com a pasta nas exclusões. `
  + `Se não der para liberar, crie o site com a opção Vite (usa o Node.js, sem este .exe).`;

/** Roda o compilador para ver se o Windows deixa. Repete 3 vezes quando o erro é de permissão: o antivírus costuma liberar depois de analisar o arquivo novo. */
async function tailwindVerify(jl, { tag = '', sha256 = '', waitMs = Number(process.env.RDR_TW_RETRY_MS) || 2000 } = {}) {
  let r;
  for (let i = 0; i < 3; i++) {
    r = await core.run(bins.tailwind(), ['--help'], { timeout: 30000 });
    if (r.ok || !TW_BLOCK.includes(r.code)) break;
    if (i < 2) { jl(`O Windows ainda não deixou executar (${r.code}); tentando de novo em ${Math.round(waitMs / 1000) || 1} s...`); await core.sleep(waitMs); }
  }
  if (r.ok) {
    fs.rmSync(twMarker(), { force: true });
    const v = tag ? String(tag).replace(/^v/, '') : ((/\bv?(\d+\.\d+\.\d+)\b/.exec(r.out) || [])[1] || '');
    if (v) setVersion('tailwindcss', v);
    return v;
  }
  if (TW_BLOCK.includes(r.code)) {
    fs.writeFileSync(twMarker(), JSON.stringify({ tag, sha256, at: new Date().toISOString() }));
    const e = new Error(twBlockedMessage()); e.blocked = true; throw e;
  }
  fs.rmSync(bins.tailwind(), { force: true }); fs.rmSync(twMarker(), { force: true });
  throw new Error('O tailwindcss.exe foi baixado mas não executa (arquivo corrompido ou de outra arquitetura). ' + r.out.slice(0, 200));
}

/** "Instalar" de novo depois de liberar a pasta: confere que o arquivo é o mesmo que foi verificado e só testa a execução. */
async function tailwindRetest(jl) {
  const mk = twReadMarker(); const exe = bins.tailwind();
  if (!mk || !exists(exe)) throw new Error('Não há compilador baixado para testar: use Instalar.');
  jl('O compilador já foi baixado e conferido (SHA-256); testando de novo, sem baixar outra vez...');
  if (!mk.sha256 || (await sha256File(exe)) !== mk.sha256) {
    fs.rmSync(exe, { force: true }); fs.rmSync(twMarker(), { force: true });
    const e = new Error('O tailwindcss.exe mudou depois da conferência (SHA-256 diferente): foi apagado, e nada que não foi conferido é executado.'); e.changed = true; throw e;
  }
  return tailwindVerify(jl, { tag: mk.tag, sha256: mk.sha256 });
}

async function installTailwind(jl) {
  if (twReadMarker() && exists(bins.tailwind())) {
    try {
      const v = await tailwindRetest(jl);
      jl(`Tailwind CSS ${v ? 'v' + v + ' ' : ''}pronto. No terminal do site: tailwindcss -i src/input.css -o public/dist/output.css --watch=always`);
      return;
    } catch (e) { if (!e.changed) throw e; jl(e.message + ' Baixando de novo.'); }
  } else if (twReadMarker()) {
    jl('O tailwindcss.exe bloqueado sumiu da pasta (quase sempre quarentena do antivírus). Baixando de novo: adicione antes a pasta ' + dir('tailwindcss') + ' às exclusões do antivírus, senão ele apaga o arquivo outra vez.');
  }
  const rel = tailwindPick(await getJson('https://api.github.com/repos/tailwindlabs/tailwindcss/releases?per_page=30'));
  if (!rel) throw new Error('Não encontrei uma release 4.x do Tailwind CSS com o .exe do Windows em github.com/tailwindlabs/tailwindcss.');
  let sums = '';
  if (rel.sumsUrl) { try { sums = (await get(rel.sumsUrl)).toString('utf8'); } catch (_) { /* o digest da API basta */ } }
  const want = tailwindHash(rel, sums);
  jl(`Baixando o Tailwind CSS ${rel.tag} (compilador independente, sem Node.js)...`);
  fs.mkdirSync(dir('tailwindcss'), { recursive: true });
  const part = tmp('tailwindcss.exe.part');
  try {
    await download(rel.url, part, jl);
    jl('Verificando a integridade (SHA-256)...');
    if ((await sha256File(part)) !== want) throw new Error('SHA-256 do Tailwind CSS não confere: download descartado.');
    try { fs.copyFileSync(part, bins.tailwind()); } catch (e) {
      if (['EBUSY', 'EPERM', 'EACCES'].includes(e.code)) throw new Error('O Windows não deixou trocar o tailwindcss.exe (em uso). Pare o Tailwind em Processos do site e tente de novo.');
      throw e;
    }
  } finally { fs.rmSync(part, { force: true }); }
  await tailwindVerify(jl, { tag: rel.tag, sha256: want });
  jl(`Tailwind CSS ${rel.tag} pronto. No terminal do site: tailwindcss -i src/input.css -o public/dist/output.css --watch=always`);
}

async function installComposer(jl) {
  jl('Baixando Composer...');
  fs.mkdirSync(dir('composer'), { recursive: true });
  fs.writeFileSync(bins.composerPhar(), await get('https://getcomposer.org/download/latest-stable/composer.phar'));
  setVersion('composer', 'latest');
  writeShims();
}

/** Adminer: gerenciador de bancos (MariaDB/MySQL e PostgreSQL) servido em db.<tld>, só para a própria máquina. */
function ensureAdminer() {
  if (!isInstalled.adminer()) return;
  let head = '';
  try { head = fs.readFileSync(bins.adminerFile(), 'latin1').slice(0, 20000); } catch (_) { return; }
  const v5 = /namespace\s+Adminer\s*;/.test(head);
  const guard = `$ip = $_SERVER['REMOTE_ADDR'] ?? '';
if (!in_array($ip, ['127.0.0.1', '::1'], true)) { http_response_code(403); exit('Somente acesso local.'); }
error_reporting(E_ALL & ~E_DEPRECATED & ~E_NOTICE & ~E_WARNING);
ini_set('display_errors', '0');
`;
  // adminer_object precisa ser GLOBAL (o Adminer checa function_exists('adminer_object') com string, sem namespace).
  const code = v5
    ? `<?php
// Gerado pelo RDR Local. Banco local sem senha: login liberado só para 127.0.0.1.
${guard}function adminer_object() {
    $plugin = new class { function login($login, $password) { return true; } };
    $cls = class_exists('Adminer\\Pluginer') ? 'Adminer\\Pluginer' : 'Adminer\\Plugins'; // v5 / v6
    return new $cls([$plugin]);
}
include __DIR__ . '/adminer.php';
`
    : `<?php
// Gerado pelo RDR Local. Banco local sem senha: login liberado só para 127.0.0.1.
${guard}function adminer_object() {
    class RdrAdminer extends Adminer { function login($login, $password) { return true; } }
    return new RdrAdminer;
}
include __DIR__ . '/adminer.php';
`;
  fs.writeFileSync(path.join(dir('adminer'), 'index.php'), code);
}

/** PHP usado pelo phpMyAdmin: o maior instalado até 8.3 (a versão 5.2 ainda não declara suporte ao 8.4); senão o padrão. */
const pmaPhp = () => phpInstalled().find((v) => parseFloat(v) <= 8.3) || phpDefault();

/** phpMyAdmin: login automático (auth config, usuário root sem senha) liberado só para 127.0.0.1. */
function ensurePma() {
  if (!isInstalled.phpmyadmin()) return;
  if (!cfg.pmaSecret) { cfg.pmaSecret = require('crypto').randomBytes(16).toString('hex'); save(); }
  const tmpDir = path.join(P.data, 'pma-tmp'); fs.mkdirSync(tmpDir, { recursive: true });
  fs.writeFileSync(path.join(dir('phpmyadmin'), 'config.inc.php'), `<?php
// Gerado pelo RDR Local. Banco local sem senha: acesso liberado só para 127.0.0.1.
if (!in_array($_SERVER['REMOTE_ADDR'] ?? '', ['127.0.0.1', '::1'], true)) { http_response_code(403); exit('Somente acesso local.'); }
error_reporting(E_ALL & ~E_DEPRECATED & ~E_NOTICE & ~E_WARNING);
$cfg['blowfish_secret'] = '${cfg.pmaSecret}';
$i = 1;
$cfg['Servers'][$i]['auth_type'] = 'config';
$cfg['Servers'][$i]['host'] = '127.0.0.1';
$cfg['Servers'][$i]['port'] = ${Number(cfg.ports.mariadb)};
$cfg['Servers'][$i]['user'] = 'root';
$cfg['Servers'][$i]['password'] = '';
$cfg['Servers'][$i]['AllowNoPassword'] = true;
$cfg['Servers'][$i]['verbose'] = 'RDR Local (MariaDB)';
$cfg['TempDir'] = '${fwd(tmpDir)}';
$cfg['UploadDir'] = '';
$cfg['SaveDir'] = '';
$cfg['ExecTimeLimit'] = 300;
$cfg['VersionCheck'] = false;
$cfg['ShowPhpInfo'] = true;
`);
}
const ensureTools = () => { ensureAdminer(); ensurePma(); };

async function installPhpMyAdmin(jl) {
  jl('Baixando phpMyAdmin (última versão estável)...');
  fs.mkdirSync(P.bin, { recursive: true });
  const zip = tmp('pma.zip');
  await download('https://www.phpmyadmin.net/downloads/phpMyAdmin-latest-all-languages.zip', zip, jl);
  await unzip(zip, dir('phpmyadmin')); fs.unlinkSync(zip);
  if (!exists(bins.pmaIndex())) throw new Error('O pacote do phpMyAdmin veio sem index.php (extração falhou).');
  const rel = fs.readdirSync(dir('phpmyadmin')).find((n) => /^RELEASE-DATE-/.test(n));
  setVersion('phpmyadmin', rel ? rel.replace('RELEASE-DATE-', '') : 'latest');
  ensurePma();
}

async function installAdminer(jl) {
  let a;
  try { a = await githubAsset('vrana/adminer', /^adminer-\d[\d.]*\.php$/); } catch (_) { a = await githubAsset('vrana/adminer', /^adminer-\d[\d.]*-en\.php$/); }
  jl(`Baixando Adminer ${a.tag}...`);
  fs.mkdirSync(dir('adminer'), { recursive: true });
  await download(a.url, bins.adminerFile(), jl);
  ensureAdminer();
  setVersion('adminer', a.tag.replace(/^v/, ''));
}

/** Atalhos php.bat e composer.bat (PHP padrão) para usar em qualquer terminal. */
function writeShims() {
  const shims = path.join(P.bin, 'shims'); fs.mkdirSync(shims, { recursive: true });
  fs.writeFileSync(path.join(shims, 'rdr.bat'), `@echo off\r\n"${process.execPath}" "${path.join(P.app, 'rdr.js')}" %*\r\n`);
  const v = phpDefault(); if (!v) return;
  const cli = bins.phpCli(v);
  fs.writeFileSync(path.join(shims, 'php.bat'), `@echo off\r\n"${cli}" %*\r\n`);
  fs.writeFileSync(path.join(shims, 'composer.bat'), `@echo off\r\n"${cli}" "${bins.composerPhar()}" %*\r\n`);
}

const INSTALLERS = {
  caddy: installCaddy, mariadb: installMariadb, postgres: installPostgres, pgvector: installPgvector,
  redis: installRedis, mailpit: installMailpit, composer: installComposer, adminer: installAdminer, phpmyadmin: installPhpMyAdmin, cloudflared: installCloudflared, meilisearch: installMeilisearch, rclone: installRclone, tailwindcss: installTailwind, git: installGit,
};
const LABELS = {
  caddy: 'Caddy — servidor web + HTTPS', mariadb: 'MariaDB (compatível com MySQL)', postgres: 'PostgreSQL',
  pgvector: 'pgvector — busca vetorial (embeddings de IA) dentro do PostgreSQL, opcional',
  redis: 'Redis', mailpit: 'Mailpit — caixa de e-mail de testes', composer: 'Composer',
  adminer: 'Adminer — visualizador de bancos (MariaDB e PostgreSQL)',
  phpmyadmin: 'phpMyAdmin — gerenciador completo do MariaDB/MySQL',
  meilisearch: 'Meilisearch — busca rápida (Laravel Scout), opcional',
  git: 'Git (MinGit) — clonar e atualizar repositórios do GitHub (opcional; use o seu, se já tiver)',
  rclone: 'rclone — envia os backups para Google Drive, Dropbox, S3… (opcional)',
  tailwindcss: 'Tailwind CSS — compilador independente, sem Node.js (opcional; ~110 MB)',
  cloudflared: 'Cloudflared — túnel público temporário para mostrar um site (opcional)',
};

// ---------- instalação inicial ("Instalar tudo") ----------
// A ordem e o que entra ficam aqui, num lugar só, para o plano mostrado na tela e a execução nunca divergirem.
const PHP_RECOMMENDED = '8.4';
const installAllSteps = (postgres) => ['caddy', 'php', 'composer', 'mariadb', 'redis', 'mailpit', 'adminer', 'phpmyadmin'].concat(postgres ? ['postgres'] : []);
/** O que a instalação inicial vai fazer agora, sem rede e sem efeito colateral. Só o PHP recomendado conta como "PHP instalado". */
function installAllPlan({ postgres = false } = {}) {
  const steps = installAllSteps(postgres).map((id) => ({
    id, label: id === 'php' ? `PHP ${PHP_RECOMMENDED}` : LABELS[id],
    installed: id === 'php' ? phpInstalled().includes(PHP_RECOMMENDED) : isInstalled[id](),
  }));
  const pending = steps.filter((s) => !s.installed).map((s) => s.id);
  return { steps, pending, nothingToDo: pending.length === 0 };
}

function install(id, jl, arg) {
  needWindows();
  if (id === 'php') return installPhp(jl, arg);
  if (!INSTALLERS[id]) throw new Error('Componente desconhecido: ' + id);
  return INSTALLERS[id](jl);
}

function listComponents() {
  return Object.keys(LABELS).map((id) => {
    const blocked = id === 'tailwindcss' && exists(twMarker());
    return { id, name: blocked ? `${LABELS[id]} — bloqueado pelo Windows ou pelo antivírus (libere a pasta e instale de novo)` : LABELS[id], installed: isInstalled[id](), version: version(id), blocked };
  });
}

module.exports = {
  githubLatestTag, latestPhpReleases, ensureAdminer, ensurePma, ensureTools, pmaPhp, ensurePhpIni, ensureAllPhpIni, bins, dir, version, phpInstalled, phpDefault, isInstalled, install, listComponents, phpAvailable, writeShims, LABELS, PHP_RECOMMENDED, installAllSteps, installAllPlan,
  PGVECTOR, pgvectorApply, pgvectorUrl, tailwindPick, tailwindHash, tailwindVerify, tailwindRetest, installTailwind,
};
