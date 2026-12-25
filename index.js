import {
  access,
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash, randomUUID } from "node:crypto";
import lunar from "lunar-javascript";

export const name = "awareness-jiuba";
export const inject = ["webServer"];

const pluginDir = resolve(fileURLToPath(new URL(".", import.meta.url)));
const sanctuaryDir = resolve(pluginDir, "sanctuary");
const UPDATE_REPO = "Digital-Farmer-CF/dsh-plugin-awareness";
const UPDATE_BRANCH = "jiuba";
const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".webp": "image/webp",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
};

const defaultHome = () =>
  join(process.env.DSH_HOME || join(homedir(), ".dsh"), "awareness-jiuba");
const today = () => new Date(Date.now() + 28800000).toISOString().slice(0, 10);

class Conflict extends Error {}

export function parse(text) {
  const yaml =
    text.match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1] || "";
  const date = yaml.match(
    /^记录日期:[ \t]*["']?(\d{4}-\d\d-\d\d)["']?[ \t]*$/m,
  )?.[1];
  const count = Number(yaml.match(/^完成次数:[ \t]*(\d+)[ \t]*$/m)?.[1]);
  if (
    date &&
    Number.isSafeInteger(count) &&
    !isNaN(Date.parse(date)) &&
    new Date(date).toISOString().startsWith(date)
  )
    return { date, count };
}

let cachedCalendar;
export function calendar(date) {
  if (cachedCalendar?.date === date) return cachedCalendar;
  const solar = { "1-1": "元旦", "5-1": "劳动节", "10-1": "国庆节" };
  const lunarDays = {
    "1-1": "春节",
    "1-15": "元宵节",
    "5-5": "端午节",
    "7-7": "七夕",
    "8-15": "中秋节",
    "9-9": "重阳节",
    "12-8": "腊八节",
  };
  const events = [];
  let lunarDate;
  for (let i = 0; i < 370 && events.length < 5; i++) {
    const d = new Date(Date.parse(date) + i * 86400000);
    const m = d.getUTCMonth() + 1;
    const day = d.getUTCDate();
    const l = lunar.Solar.fromYmd(d.getUTCFullYear(), m, day).getLunar();
    if (!i) lunarDate = l.getMonthInChinese() + "月" + l.getDayInChinese();
    const evName =
      solar[m + "-" + day] || lunarDays[l.getMonth() + "-" + l.getDay()];
    if (evName) events.push({ name: evName, n: i, date: d.toISOString().slice(0, 10) });
  }
  return (cachedCalendar = { date, lunarDate, events });
}

async function optional(path) {
  try {
    return await readFile(path, "utf8");
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
    return null;
  }
}

async function exists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function save(path, before, after) {
  if (before === null)
    return writeFile(path, after, { flag: "wx", mode: 0o600 });
  const tmp = path + "." + randomUUID() + ".tmp";
  try {
    const meta = await lstat(path);
    if (!meta.isFile()) throw new Conflict("记录不是普通文件");
    await writeFile(tmp, after, { flag: "wx", mode: meta.mode & 0o777 });
    if ((await optional(path)) !== before)
      throw new Conflict("记录已变化，请刷新后重试");
    await rename(tmp, path);
  } finally {
    await unlink(tmp).catch(() => {});
  }
}

const defaults = {
  tower: [2, 91],
  toys: [18, 98],
  pot: [50, 46],
  lamp: [82, 78],
  books: [100, 68],
  bed: [99, 100],
};

function readLayout(raw) {
  if (raw === null) return { ...defaults };
  const { layout } = JSON.parse(raw);
  if (!layout || typeof layout !== "object" || Array.isArray(layout))
    throw new Conflict("请核对小屋布局");
  return layout;
}

function readLocalBows(raw) {
  if (raw === null) return {};
  const obj = JSON.parse(raw);
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return {};
  return obj;
}

function readLocalConfig(raw) {
  if (raw === null) return {};
  try {
    const obj = JSON.parse(raw);
    return obj && typeof obj === "object" && !Array.isArray(obj) ? obj : {};
  } catch {
    return {};
  }
}

function normalizeServerBills(rawList) {
  if (!Array.isArray(rawList)) return null;
  const out = [];
  for (let i = 0; i < Math.min(rawList.length, 100); i++) {
    const x = rawList[i];
    if (!x || typeof x !== "object" || typeof x.name !== "string") continue;
    const name = x.name.trim().slice(0, 40);
    if (!name) continue;
    out.push({
      id: typeof x.id === "string" && x.id.trim() ? x.id.trim().slice(0, 64) : "b-" + i,
      name,
      day: Math.min(31, Math.max(1, Math.floor(Number(x.day) || 1))),
      amount:
        x.amount === "" || x.amount === null || x.amount === undefined
          ? ""
          : String(x.amount).slice(0, 24),
      currency: x.currency === "$" ? "$" : "¥",
      icon: typeof x.icon === "string" && x.icon.trim() ? x.icon.trim().slice(0, 24) : "other",
    });
  }
  return out;
}

function readLocalBills(raw) {
  if (raw === null) return null;
  try {
    return normalizeServerBills(JSON.parse(raw));
  } catch {
    return null;
  }
}

/**
 * Storage engine:
 * - Zero external requirements by default: stores bowing counts in `<dir>/bows.json`.
 * - Optional Obsidian mode: if `vault` is set (via `PRACTICE_GARDEN_VAULT` env var, plugin config,
 *   or local `<dir>/config.json` -> `obsidianVault`) AND `<vault>/Wiki/buddhism/大礼拜/每日记录` exists,
 *   reads & writes Obsidian markdown records seamlessly.
 */
export function store(vault, dir) {
  const cache = new Map();
  const room = join(dir, "cottage.json");
  const reading = join(dir, "reading.json");
  const bowsFile = join(dir, "bows.json");
  const billsFile = join(dir, "bills.json");
  const configFile = join(dir, "config.json");

  async function resolveObsidian() {
    let activeVault = typeof vault === "string" ? vault.trim() : "";
    if (!activeVault) {
      const cfg = readLocalConfig(await optional(configFile));
      if (typeof cfg.obsidianVault === "string" && cfg.obsidianVault.trim()) {
        activeVault = cfg.obsidianVault.trim();
      }
    }
    if (!activeVault) return null;
    const base = join(activeVault, "Wiki/buddhism/大礼拜");
    const folder = join(base, "每日记录");
    return (await exists(folder)) ? { base, folder } : null;
  }

  async function scanLocal(date) {
    const map = readLocalBows(await optional(bowsFile));
    let total = 0;
    const daily = new Map();
    for (const [k, v] of Object.entries(map)) {
      const n = Number(v);
      if (Number.isSafeInteger(n) && n > 0) {
        total += n;
        daily.set(k, n);
      }
    }
    return { total, invalid: 0, current: daily.get(date) || 0, matches: [], daily };
  }

  async function scanObsidian(folder, date) {
    let total = 0;
    let invalid = 0;
    let current = 0;
    const matches = [];
    const daily = new Map();
    for (const f of await readdir(folder, { withFileTypes: true })) {
      if (!f.isFile() || !f.name.endsWith(".md")) continue;
      const path = join(folder, f.name);
      const info = await lstat(path);
      const key = [info.ino, info.size, info.ctimeMs].join("/");
      if (cache.get(path)?.key !== key)
        cache.set(path, { key, row: parse(await readFile(path, "utf8")) });
      const row = cache.get(path).row;
      if (!row) {
        invalid++;
        continue;
      }
      total += row.count;
      if (row.count) daily.set(row.date, (daily.get(row.date) || 0) + row.count);
      if (row.date === date) {
        matches.push(path);
        current += row.count;
      }
    }
    return { total, invalid, current, matches, daily };
  }

  async function state() {
    const date = today();
    const obs = await resolveObsidian();
    const { total, invalid, current, daily } = obs
      ? await scanObsidian(obs.folder, date)
      : await scanLocal(date);
    let sum = 0;
    const history = [...daily.keys()]
      .sort()
      .map((day) => [day, (sum += daily.get(day))]);
    const days = new Set(JSON.parse((await optional(reading)) ?? "[]"));
    const readDays = [...days].sort();
    let layout;
    try {
      layout = readLayout(await optional(room));
    } catch {
      layout = null;
    }
    const bills = readLocalBills(await optional(billsFile));
    return {
      ...calendar(date),
      layout,
      defaults,
      history,
      readDays,
      total,
      current,
      invalid,
      read: days.has(date),
      reading: days.size,
      bills,
      storageMode: obs ? "obsidian" : "local",
    };
  }

  let pending = Promise.resolve();
  function saveBills(rawList) {
    const list = normalizeServerBills(rawList);
    if (!list) throw new Conflict("账单格式有误");
    const task = pending.then(async () => {
      await mkdir(dir, { recursive: true });
      const before = await optional(billsFile);
      await save(billsFile, before, JSON.stringify(list, null, 2));
    });
    pending = task.catch(() => {});
    return task;
  }

  function water(body) {
    const task = pending.then(async () => {
      const date = today();
      if (body.date !== date) throw new Conflict("日期已变，请刷新");
      if (body.kind === "place") {
        const { id, position } = body;
        if (typeof id !== "string" || !Object.hasOwn(defaults, id))
          throw new Conflict("找不到这件家具");
        const before = await optional(room);
        const layout = readLayout(before);
        if (position === null) delete layout[id];
        else {
          if (
            !Array.isArray(position) ||
            position.length !== 2 ||
            !position.every((n) => Number.isFinite(n) && n >= 0 && n <= 100)
          )
            throw new Conflict("请把家具放在屋内");
          layout[id] = position;
        }
        await mkdir(dir, { recursive: true });
        await save(room, before, JSON.stringify({ layout }));
        return;
      }
      if (body.kind === "read") {
        await mkdir(dir, { recursive: true });
        const before = await optional(reading);
        const days = new Set(JSON.parse(before ?? "[]"));
        if (!days.has(date))
          await save(reading, before, JSON.stringify([...days, date]));
        return;
      }
      const amount = body.amount;
      if (body.kind !== "bow" || !Number.isSafeInteger(amount) || amount <= 0)
        throw new Conflict("请输入正整数");

      const obs = await resolveObsidian();
      if (!obs) {
        await mkdir(dir, { recursive: true });
        const before = await optional(bowsFile);
        const map = readLocalBows(before);
        const current = Number(map[date]) || 0;
        if (body.expected !== current || !Number.isSafeInteger(current + amount))
          throw new Conflict("次数已变化或过大，请刷新核对");
        map[date] = current + amount;
        await save(bowsFile, before, JSON.stringify(map, null, 2));
        return;
      }

      const { current, matches } = await scanObsidian(obs.folder, date);
      if (matches.length > 1)
        throw new Conflict("今天有多份记录，请先在 Obsidian 核对");
      if (body.expected !== current || !Number.isSafeInteger(current + amount))
        throw new Conflict("次数已变化或过大，请刷新核对");
      const path = matches[0] || join(obs.folder, date + ".md");
      const before = await optional(path);
      if ((before === null) !== !matches.length)
        throw new Conflict("当天文件已变化，请核对原笔记");
      const templatePath = join(obs.base, "每日记录模板.md");
      const fallbackTemplate = `---\n记录日期: ${date}\n完成次数: 0\n---\n`;
      const rawTemplate = (await optional(templatePath)) ?? fallbackTemplate;
      const text = before ?? rawTemplate.replaceAll("{{日期}}", date);
      const row = parse(text);
      if (
        row?.date !== date ||
        row.count !== current ||
        text.match(/^完成次数:/gm)?.length !== 1
      )
        throw new Conflict("请核对当日记录或模板格式");
      await save(
        path,
        before,
        text.replace(
          /^(完成次数:[ \t]*)\d+/m,
          (_, prefix) => prefix + (current + amount),
        ),
      );
    });
    pending = task.catch(() => {});
    return task;
  }

  return { state, water, saveBills };
}

function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function isAllowedUpdateFile(rel) {
  if (typeof rel !== "string" || !rel || rel.startsWith("/") || rel.includes(".."))
    return false;
  if (
    rel === "index.js" ||
    rel === "client.js" ||
    rel === "package.json" ||
    rel === "cordis.patch.yml" ||
    rel === "README.md" ||
    rel === "LICENSE"
  ) {
    return true;
  }
  return rel.startsWith("sanctuary/") && /^[a-zA-Z0-9._/-]+$/.test(rel);
}

async function fetchWithTimeout(url, ms = 12000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(url, { signal: ctrl.signal, cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  } finally {
    clearTimeout(timer);
  }
}

async function fetchRepoFile(repo, branch, rel, bust = "") {
  const q = bust ? `?t=${bust}` : "";
  const urls = [
    `https://raw.githubusercontent.com/${repo}/${branch}/${rel}${q}`,
    `https://cdn.jsdelivr.net/gh/${repo}@${branch}/${rel}${q}`,
  ];
  let lastErr;
  for (const url of urls) {
    try {
      const buf = await fetchWithTimeout(url);
      return { buf, source: url.includes("jsdelivr") ? "jsdelivr" : "github" };
    } catch (e) {
      lastErr = e;
    }
  }
  throw new Conflict("无法连接更新源，请检查网络后重试" + (lastErr ? "" : ""));
}

async function readLocalRelease(dir = pluginDir) {
  const raw = await optional(join(dir, "release.json"));
  if (!raw) {
    const pkgRaw = await optional(join(dir, "package.json"));
    const version = pkgRaw ? JSON.parse(pkgRaw).version || "0.0.0" : "0.0.0";
    return {
      repo: UPDATE_REPO,
      branch: UPDATE_BRANCH,
      version,
      buildTime: "",
      notes: "",
      files: {},
    };
  }
  return JSON.parse(raw);
}

export async function checkUpdate(dir = pluginDir) {
  const local = await readLocalRelease(dir);
  const repo = local.repo || UPDATE_REPO;
  const branch = local.branch || UPDATE_BRANCH;
  const { buf, source } = await fetchRepoFile(repo, branch, "release.json", String(Date.now()));
  const remote = JSON.parse(buf.toString("utf8"));
  if (!remote || typeof remote !== "object" || !remote.files || typeof remote.files !== "object") {
    throw new Conflict("远端更新清单格式异常");
  }
  if (remote.branch !== UPDATE_BRANCH) {
    throw new Conflict("更新分支不匹配，已自动拦截");
  }
  if (false) {
    throw new Conflict("远端更新清单格式异常");
  }
  let changed = 0;
  for (const [rel, expectedHash] of Object.entries(remote.files)) {
    if (!isAllowedUpdateFile(rel)) continue;
    const full = resolve(dir, rel);
    if (!full.startsWith(dir + sep)) continue;
    try {
      const cur = await readFile(full);
      if (sha256(cur) !== expectedHash) changed++;
    } catch {
      changed++;
    }
  }
  const hasUpdate =
    changed > 0 ||
    remote.version !== local.version ||
    (remote.buildTime && remote.buildTime !== local.buildTime);
  return {
    hasUpdate,
    changedFiles: changed,
    currentVersion: local.version || "1.0.0",
    latestVersion: remote.version || local.version || "1.0.0",
    currentBuildTime: local.buildTime || "",
    latestBuildTime: remote.buildTime || "",
    currentNotes: typeof local.notes === "string" ? local.notes : "",
    latestNotes: typeof remote.notes === "string" ? remote.notes : "",
    source,
    remote,
  };
}

let updateRunning = false;
export async function applyUpdate(dir = pluginDir) {
  if (updateRunning) throw new Conflict("正在更新中，请稍候");
  updateRunning = true;
  const staged = [];
  try {
    const info = await checkUpdate(dir);
    if (!info.hasUpdate) {
      return {
        ok: true,
        alreadyLatest: true,
        updatedCount: 0,
        version: info.currentVersion,
        needsRestart: false,
      };
    }
    const remote = info.remote;
    const repo = remote.repo || UPDATE_REPO;
    const branch = remote.branch || UPDATE_BRANCH;
    const bust = String(Date.now());

    // Download & verify SHA-256 for every changed file into temp files first
    for (const [rel, expectedHash] of Object.entries(remote.files)) {
      if (!isAllowedUpdateFile(rel)) {
        throw new Conflict("更新清单包含非法路径：" + rel);
      }
      const dest = resolve(dir, rel);
      if (!dest.startsWith(dir + sep)) {
        throw new Conflict("更新路径越界");
      }
      try {
        const cur = await readFile(dest);
        if (sha256(cur) === expectedHash) continue;
      } catch {}

      const { buf } = await fetchRepoFile(repo, branch, rel, bust);
      if (sha256(buf) !== expectedHash) {
        throw new Conflict("文件校验未通过：" + rel);
      }
      await mkdir(dirname(dest), { recursive: true });
      const tmp = dest + "." + randomUUID() + ".tmp";
      await writeFile(tmp, buf, { mode: 0o644 });
      staged.push({ tmp, dest });
    }

    // Also stage updated release.json
    const relDest = join(dir, "release.json");
    const relTmp = relDest + "." + randomUUID() + ".tmp";
    await writeFile(relTmp, JSON.stringify(remote, null, 2) + "\n", { mode: 0o644 });
    staged.push({ tmp: relTmp, dest: relDest });

    // Atomically rename every staged file (safely breaks pnpm hardlinks!)
    for (const item of staged) {
      await rename(item.tmp, item.dest);
    }

    return {
      ok: true,
      alreadyLatest: false,
      updatedCount: staged.length - 1,
      version: remote.version || info.latestVersion,
      notes: typeof remote.notes === "string" ? remote.notes : "",
      needsRestart: true,
    };
  } catch (e) {
    for (const item of staged) {
      await unlink(item.tmp).catch(() => {});
    }
    throw e;
  } finally {
    updateRunning = false;
  }
}

export function apply(ctx, config = {}) {
  const vault =
    (typeof config?.obsidianVault === "string" && config.obsidianVault.trim()) ||
    process.env.PRACTICE_GARDEN_VAULT ||
    "";
  const db = store(vault, defaultHome());
  const prefix = "/api/awareness-jiuba";
  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: "prefix",
        path: prefix,
        async handler(req, res) {
          const route = req.url.split("?")[0].slice(prefix.length);
          if (
            req.method === "GET" &&
            (route === "/sanctuary" ||
              route === "/sanctuary/" ||
              route.startsWith("/sanctuary/"))
          ) {
            try {
              const rel =
                route === "/sanctuary" || route === "/sanctuary/"
                  ? "index.html"
                  : decodeURIComponent(route.slice("/sanctuary/".length));
              const full = resolve(sanctuaryDir, rel);
              if (
                full !== sanctuaryDir &&
                !full.startsWith(sanctuaryDir + sep)
              ) {
                res.statusCode = 403;
                res.end("Forbidden");
                return;
              }
              const buf = await readFile(full);
              res.setHeader(
                "Cache-Control",
                rel.startsWith("assets/")
                  ? "public, max-age=31536000, immutable"
                  : "no-cache",
              );
              res.setHeader(
                "Content-Type",
                mimeTypes[extname(full).toLowerCase()] ||
                  "application/octet-stream",
              );
              res.end(buf);
            } catch (e) {
              res.statusCode = e?.code === "ENOENT" ? 404 : 500;
              res.setHeader("Content-Type", "text/plain; charset=utf-8");
              res.end(e?.code === "ENOENT" ? "Not found" : "Internal error");
            }
            return;
          }
          res.setHeader("Cache-Control", "no-store");
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          try {
            let result;
            if (req.method === "GET" && route === "/counts") {
              const local = await readLocalRelease();
              result = {
                ...(await db.state()),
                pluginVersion: local.version || "1.4.3",
                pluginNotes: typeof local.notes === "string" ? local.notes : "",
              };
            } else if (req.method === "GET" && route === "/update-check") {
              const info = await checkUpdate();
              const { remote: _omit, ...safe } = info;
              result = safe;
            } else if (
              req.method === "POST" &&
              route === "/update-apply" &&
              req.headers["x-cf-action"] === "update" &&
              (!req.headers["sec-fetch-site"] ||
                req.headers["sec-fetch-site"] === "same-origin")
            ) {
              result = await applyUpdate();
            } else if (
              req.method === "POST" &&
              route === "/bills" &&
              req.headers["x-cf-action"] === "bills" &&
              req.headers["content-type"] === "application/json" &&
              (!req.headers["sec-fetch-site"] ||
                req.headers["sec-fetch-site"] === "same-origin")
            ) {
              let body = "";
              for await (const chunk of req) {
                body += chunk;
                if (body.length > 32768) throw new Conflict("账单数据过长");
              }
              const parsed = JSON.parse(body);
              await db.saveBills(parsed?.bills);
              result = { ok: true };
            } else if (
              req.method === "POST" &&
              route === "/water" &&
              req.headers["x-cf-action"] === "water" &&
              req.headers["content-type"] === "application/json" &&
              (!req.headers["sec-fetch-site"] ||
                req.headers["sec-fetch-site"] === "same-origin")
            ) {
              let body = "";
              for await (const chunk of req) {
                body += chunk;
                if (body.length > 512) throw new Conflict("请求过长");
              }
              await db.water(JSON.parse(body));
              result = { ok: true };
            } else {
              res.statusCode = 404;
              result = { error: "无效请求" };
            }
            res.end(JSON.stringify(result));
          } catch (e) {
            res.statusCode = e instanceof Conflict ? 409 : 500;
            res.end(
              JSON.stringify({
                error:
                  e instanceof Conflict
                    ? e.message
                    : "操作未确认，请刷新后核对记录",
              }),
            );
          }
        },
      }),
    "awareness",
  );
}
