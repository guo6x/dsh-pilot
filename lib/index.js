// src/index.js
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute as isAbsolute2, join as join2 } from "node:path";

// src/browser.js
import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
function browserCandidates(platform = process.platform, env = process.env) {
  if (platform === "win32") return [
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    env.LOCALAPPDATA && join(env.LOCALAPPDATA, "Microsoft", "Edge", "Application", "msedge.exe"),
    env.LOCALAPPDATA && join(env.LOCALAPPDATA, "Google", "Chrome", "Application", "chrome.exe")
  ].filter(Boolean);
  if (platform === "darwin") return [
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
  ];
  return ["/usr/bin/microsoft-edge", "/usr/bin/microsoft-edge-stable", "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser"];
}
function findBrowserPath({ edgePath = null, platform = process.platform, env = process.env, exists = existsSync } = {}) {
  if (edgePath !== null) {
    if (typeof edgePath !== "string" || !isAbsolute(edgePath) || !exists(edgePath)) {
      throw new Error("pilot: configured browser executable must be an existing absolute path: " + edgePath);
    }
    return edgePath;
  }
  const found = browserCandidates(platform, env).find((path) => exists(path));
  if (found === void 0) throw new Error("pilot: no Edge/Chrome executable found; install one or set DSH_PILOT_BROWSER / config.edgePath to its absolute path");
  return found;
}

// src/http-trust.js
var LOOPBACKS = /* @__PURE__ */ new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
var LOCAL_HOSTS = /* @__PURE__ */ new Set(["localhost", "127.0.0.1", "[::1]"]);
function requestRejection(req) {
  const deny = (error) => ({ status: 403, error });
  if (!LOOPBACKS.has(req.socket?.remoteAddress)) return deny("loopback only");
  const host = req.headers?.host;
  if (typeof host !== "string" || host !== host.trim() || /[\s,@/\\?#]/.test(host)) return deny("invalid local Host");
  const protocol = req.socket?.encrypted ? "https:" : "http:";
  let authority;
  try {
    authority = new URL(protocol + "//" + host);
  } catch {
    return deny("invalid local Host");
  }
  if (!LOCAL_HOSTS.has(authority.hostname) || authority.username || authority.password) return deny("local Host required");
  const port = Number(authority.port || (protocol === "https:" ? 443 : 80));
  if (req.socket?.localPort !== void 0 && port !== req.socket.localPort) return deny("Host port does not match the local listener");
  const site = req.headers?.["sec-fetch-site"];
  if (site !== void 0 && site !== "same-origin" && site !== "none") return deny("same-origin browser request required");
  const origin = req.headers?.origin;
  if (origin !== void 0) {
    if (typeof origin !== "string") return deny("invalid Origin");
    let source;
    try {
      source = new URL(origin);
    } catch {
      return deny("invalid Origin");
    }
    if (origin !== source.origin || source.origin !== authority.origin) return deny("Origin must match the local Host");
  }
  if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) {
    const type = req.headers?.["content-type"];
    if (typeof type !== "string" || type.split(";")[0].trim().toLowerCase() !== "application/json") {
      return { status: 415, error: "application/json required" };
    }
  }
  return null;
}

// src/index.js
var name = "dsh-pilot";
var inject = ["webServer", "tools"];
var MAX_TEXT = 8e3;
var MAX_EVAL = 2e4;
var MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024;
var MAX_UPLOAD_BYTES = 100 * 1024 * 1024;
var MAX_LOG = 200;
var MAX_ELEMENTS = 200;
var MAX_FILL_FIELDS = 20;
var MAX_UPLOAD_FILES = 10;
var NAV_TIMEOUT_MS = 2e4;
var POOL_CAP = 8;
var EVICTION_GRACE_MS = 60 * 1e3;
var PROFILE_PREFIX = "dsh-pilot-";
var LOOPBACK_HOSTNAMES = /* @__PURE__ */ new Set(["127.0.0.1", "localhost", "[::1]"]);
var PROFILE_OWNER = ".dsh-pilot-owner.json";
var PROFILE_DIR_PATTERN = /^dsh-pilot-[A-Za-z0-9]{6}$/;
var PROFILE_REMOVE_ATTEMPTS = 4;
var PROFILE_REMOVE_BACKOFF_MS = 200;
var STALE_PROFILE_AGE_MS = 60 * 60 * 1e3;
var PROFILE_BACKLOG_ATTEMPTS = 3;
var liveProfileDirs = /* @__PURE__ */ new Set();
var profileCleanupBacklog = /* @__PURE__ */ new Map();
var profileRemovals = /* @__PURE__ */ new Map();
var profileSweepStarted = false;
var sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function canBind(port) {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.unref();
    probe.once("error", () => resolve(false));
    probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(true)));
  });
}
async function removeProfileDir(dir, note) {
  let task = profileRemovals.get(dir);
  if (task === void 0) {
    task = removeProfileDirNow(dir, note);
    profileRemovals.set(dir, task);
  }
  try {
    return await task;
  } finally {
    if (profileRemovals.get(dir) === task) profileRemovals.delete(dir);
  }
}
async function removeProfileDirNow(dir, note) {
  let lastError = null;
  for (let attempt = 1; attempt <= PROFILE_REMOVE_ATTEMPTS; attempt++) {
    try {
      await rm(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 });
      return true;
    } catch (error) {
      lastError = error;
      if (attempt < PROFILE_REMOVE_ATTEMPTS) await sleep(PROFILE_REMOVE_BACKOFF_MS * attempt);
    }
  }
  const reason = lastError?.code ?? lastError?.message ?? "unknown error";
  note?.("warn", `browser profile ${dir} could not be removed (${reason}); queued for the next start-up sweep`);
  return false;
}
async function gcStaleProfiles() {
  for (const [dir, attempts] of [...profileCleanupBacklog]) {
    if (liveProfileDirs.has(dir)) {
      profileCleanupBacklog.delete(dir);
      continue;
    }
    if (await removeProfileDir(dir)) profileCleanupBacklog.delete(dir);
    else if (attempts + 1 >= PROFILE_BACKLOG_ATTEMPTS) profileCleanupBacklog.delete(dir);
    else profileCleanupBacklog.set(dir, attempts + 1);
  }
  let entries = [];
  try {
    entries = await readdir(tmpdir(), { withFileTypes: true });
  } catch {
    return;
  }
  const cutoff = Date.now() - STALE_PROFILE_AGE_MS;
  for (const entry of entries) {
    if (!entry.isDirectory() || !PROFILE_DIR_PATTERN.test(entry.name)) continue;
    const dir = join2(tmpdir(), entry.name);
    if (liveProfileDirs.has(dir) || profileCleanupBacklog.has(dir)) continue;
    let modified = 0;
    try {
      modified = (await stat(dir)).mtimeMs;
    } catch {
      continue;
    }
    if (modified > cutoff) continue;
    let owner;
    try {
      owner = JSON.parse(await readFile(join2(dir, PROFILE_OWNER), "utf8"));
    } catch {
      continue;
    }
    if (owner?.version !== 1 || owner.browserPidSource !== "cdp") continue;
    if (!validPid(owner.ownerPid) || !validPid(owner.browserPid)) continue;
    if (processIsAlive(owner.ownerPid) || processIsAlive(owner.browserPid)) continue;
    await removeProfileDir(dir);
  }
}
var validPid = (pid) => Number.isSafeInteger(pid) && pid > 0;
function processIsAlive(pid) {
  if (!validPid(pid)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== "ESRCH";
  }
}
var Cdp = class {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = /* @__PURE__ */ new Map();
    this.events = /* @__PURE__ */ new Map();
    this.waiters = /* @__PURE__ */ new Set();
    this.closed = false;
    this.ready = new Promise((resolve, reject) => {
      this.rejectReady = reject;
      this.ws.addEventListener("open", resolve, { once: true });
      this.ws.addEventListener("error", () => this.fail(new Error("pilot: websocket connect failed")), { once: true });
    });
    void this.ready.catch(() => {
    });
    this.ws.addEventListener("close", () => this.fail(new Error("pilot: CDP connection closed")), { once: true });
    this.ws.addEventListener("message", (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      if (msg.id !== void 0) {
        const pending = this.pending.get(msg.id);
        if (pending === void 0) return;
        this.pending.delete(msg.id);
        if (msg.error) pending.reject(new Error("pilot: cdp " + msg.error.code + " " + msg.error.message));
        else pending.resolve(msg.result);
      } else if (msg.method !== void 0) {
        for (const listener of [...this.events.get(msg.method) ?? []]) listener(msg.params);
      }
    });
  }
  async call(method, params = {}, timeoutMs = 15e3) {
    await this.ready;
    if (this.closed) throw new Error("pilot: CDP connection closed");
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("pilot: cdp timeout " + method));
      }, timeoutMs);
      const pending = {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        }
      };
      this.pending.set(id, pending);
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (error) {
        this.pending.delete(id);
        pending.reject(error);
      }
    });
  }
  once(method, timeoutMs = 15e3, signal) {
    if (this.closed) return Promise.reject(new Error("pilot: CDP connection closed"));
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        const list2 = this.events.get(method) ?? [];
        const at = list2.indexOf(listener);
        if (at !== -1) list2.splice(at, 1);
        if (list2.length === 0) this.events.delete(method);
        this.waiters.delete(cancel);
        signal?.removeEventListener("abort", aborted);
      };
      const listener = (params) => {
        cleanup();
        resolve(params);
      };
      const cancel = (error) => {
        cleanup();
        reject(error);
      };
      const aborted = () => cancel(new Error("pilot: event wait aborted"));
      const timer = setTimeout(() => cancel(new Error("pilot: event timeout " + method)), timeoutMs);
      timer.unref?.();
      this.waiters.add(cancel);
      const list = this.events.get(method) ?? [];
      list.push(listener);
      this.events.set(method, list);
      if (signal?.aborted) aborted();
      else signal?.addEventListener("abort", aborted, { once: true });
    });
  }
  fail(error) {
    if (this.closed) return;
    this.closed = true;
    this.rejectReady?.(error);
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
    for (const cancel of [...this.waiters]) cancel(error);
    this.waiters.clear();
    this.events.clear();
  }
  close() {
    this.fail(new Error("pilot: CDP connection closed"));
    try {
      this.ws.close();
    } catch {
    }
  }
};
var Pilot = class {
  constructor(options = {}) {
    this.status = "stopped";
    this.url = "";
    this.title = "";
    this.lastShot = null;
    this.lastShotAt = 0;
    this.lastError = "";
    this.log = [];
    this.child = null;
    this.cdp = null;
    this.port = 0;
    this.devtools = null;
    this.launcherExited = false;
    this.browserPid = null;
    this.browserPidSource = "unknown";
    this.profileDir = null;
    this.opLock = Promise.resolve();
    this.stopping = false;
    this.lastUsedAt = Date.now();
    this.edgePath = options.edgePath ?? process.env.DSH_PILOT_BROWSER ?? null;
    this.startTask = null;
    this.stopTask = null;
    const envHeaded = process.env.DSH_PILOT_HEADED;
    this.headed = options.headed ?? (envHeaded === void 0 ? false : !["", "0", "false"].includes(envHeaded.trim().toLowerCase()));
    this.windowWidth = Number.isInteger(options.windowWidth) && options.windowWidth > 0 && options.windowWidth <= 16384 ? options.windowWidth : 1440;
    this.windowHeight = Number.isInteger(options.windowHeight) && options.windowHeight > 0 && options.windowHeight <= 16384 ? options.windowHeight : 900;
    this.lastSnapshot = null;
    this.activeOps = 0;
    this.disposed = false;
  }
  note(type, msg) {
    this.log.push({ t: Date.now(), type, msg: String(msg).slice(0, 500) });
    if (this.log.length > MAX_LOG) this.log.splice(0, this.log.length - MAX_LOG);
  }
  state() {
    return {
      status: this.status,
      url: this.url,
      title: this.title,
      error: this.lastError,
      pid: this.child?.pid ?? null,
      port: this.port,
      shotAt: this.lastShotAt,
      log: this.log.slice(-50)
    };
  }
  findEdge() {
    return findBrowserPath({ edgePath: this.edgePath });
  }
  async pickPort(base = 9222) {
    for (let port = base; port < base + 40; port++) {
      if (await canBind(port)) return port;
    }
    return null;
  }
  async withOp(operation) {
    this.activeOps += 1;
    const run = this.opLock.then(operation, operation);
    this.opLock = run.catch(() => {
    });
    try {
      return await run;
    } finally {
      this.activeOps -= 1;
    }
  }
  async ensure() {
    if (this.disposed) throw new Error("pilot: this browser session was disposed; open a new session");
    if (this.status === "ready" && this.cdp !== null && !this.cdp.closed) return;
    if (this.startTask !== null) return this.startTask;
    const task = this.startBrowser();
    this.startTask = task;
    try {
      await task;
    } finally {
      if (this.startTask === task) this.startTask = null;
    }
  }
  /** Spawn the browser process. Tests override this to emulate a launcher stub. */
  spawnBrowser(edge, argv) {
    return spawn(edge, argv, { stdio: "ignore", windowsHide: !this.headed });
  }
  async startBrowser() {
    if (this.child !== null || this.devtools !== null) await this.stop();
    if (this.profileDir !== null) {
      const removed = await this.releaseProfile();
      if (!removed) throw new Error("pilot: the previous browser profile could not be removed; refusing to start another browser until cleanup succeeds");
    }
    this.status = "starting";
    this.devtools = null;
    this.launcherExited = false;
    this.browserPid = null;
    this.browserPidSource = "unknown";
    if (!profileSweepStarted) {
      profileSweepStarted = true;
      void gcStaleProfiles();
    }
    this.note("info", "launching browser");
    try {
      const edge = this.findEdge();
      const dir = await mkdtemp(join2(tmpdir(), PROFILE_PREFIX));
      this.profileDir = dir;
      liveProfileDirs.add(dir);
      const owner = { version: 1, ownerPid: process.pid, browserPid: null, browserPidSource: "unknown" };
      await writeFile(join2(dir, PROFILE_OWNER), JSON.stringify(owner));
      const argv = ["--remote-debugging-port=0", "--user-data-dir=" + dir, "--no-first-run", "--no-default-browser-check", "--disable-features=Translate"];
      if (this.headed) argv.push("--window-size=" + this.windowWidth + "," + this.windowHeight);
      else argv.push("--headless=new", "--disable-gpu");
      argv.push("about:blank");
      const child = this.spawnBrowser(edge, argv);
      this.child = child;
      child.once("exit", (code, signal) => {
        if (this.child !== child) return;
        const wasStopping = this.stopping;
        this.child = null;
        if (this.status === "starting") {
          this.launcherExited = true;
          this.note("info", "launcher exited (code=" + code + "); waiting for the browser endpoint");
          void this.markBrowserUnknown(dir);
          return;
        }
        void (async () => {
          let state = await this.endpointState();
          for (let attempt = 0; attempt < 3 && state === "gone"; attempt++) {
            await sleep(300);
            state = await this.endpointState();
          }
          if (state === "ours") {
            this.launcherExited = true;
            this.note("info", "launcher exited; the browser still owns its endpoint");
            void this.markBrowserUnknown(dir);
            return;
          }
          this.cdp?.close();
          this.cdp = null;
          this.status = "stopped";
          if (!wasStopping) {
            this.lastError = "browser exited (code=" + code + " signal=" + (signal ?? "none") + ")";
            this.note("error", this.lastError);
            void this.releaseProfile(dir);
          }
        })().catch(() => {
        });
      });
      child.once("error", (error) => {
        if (this.child !== child) return;
        this.child = null;
        this.cdp?.close();
        this.cdp = null;
        this.status = "error";
        this.lastError = "browser failed to start: " + (error?.message ?? error);
        this.note("error", this.lastError);
        void this.releaseProfile(dir);
      });
      const endpoint = await this.waitForDevTools(dir, child);
      this.port = endpoint.port;
      this.devtools = { port: endpoint.port, path: endpoint.path };
      await this.waitForVersion(endpoint.port, endpoint.path, child);
      const provenPid = await this.discoverBrowserPid();
      if (provenPid !== null) {
        this.browserPid = provenPid;
        this.browserPidSource = "cdp";
        await this.writeOwnerMarker(dir);
        this.note("info", "browser pid proven over CDP: " + provenPid);
      } else {
        await this.writeOwnerMarker(dir);
      }
      const tab = await this.newTab(endpoint.port, "about:blank");
      if (this.stopping) throw new Error("pilot: browser stopped during launch");
      if (this.child !== null && this.child !== child) throw new Error(this.lastError || "pilot: browser launch was superseded");
      this.cdp = new Cdp(tab.webSocketDebuggerUrl);
      await this.cdp.call("Page.enable");
      await this.cdp.call("Runtime.enable");
      await this.cdp.call("DOM.enable");
      this.status = "ready";
      this.lastError = "";
      this.note("info", "browser ready on port " + this.port);
    } catch (error) {
      this.lastError = String(error.message ?? error);
      this.note("error", this.lastError);
      try {
        await this.stop();
      } catch (cleanupError) {
        this.note("warn", "launch cleanup failed: " + cleanupError.message);
      }
      this.status = "error";
      throw error;
    }
  }
  async waitForDevTools(dir, child) {
    const deadline = Date.now() + NAV_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (this.stopping) throw new Error("pilot: browser stopped during launch");
      if (this.child !== null && this.child !== child) {
        throw new Error(this.lastError || "pilot: browser launch was superseded");
      }
      try {
        const [rawPort, path] = (await readFile(join2(dir, "DevToolsActivePort"), "utf8")).trim().split(String.fromCharCode(10)).map((line) => line.trim());
        const port = Number(rawPort);
        if (Number.isInteger(port) && port > 0 && port < 65536 && /^[/]devtools[/]browser[/][A-Za-z0-9-]+$/.test(path)) return { port, path };
      } catch {
      }
      await sleep(50);
    }
    throw new Error("pilot: browser did not write its private DevTools endpoint in time");
  }
  async waitForVersion(port, expectedPath, child = this.child) {
    const deadline = Date.now() + NAV_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (this.stopping) throw new Error("pilot: browser stopped during launch");
      if (this.child !== null && this.child !== child) throw new Error(this.lastError || "pilot: browser launch was superseded");
      try {
        const res = await fetch("http://127.0.0.1:" + port + "/json/version", { signal: AbortSignal.timeout(1e3) });
        if (res.ok) {
          const version = await res.json();
          const endpoint = new URL(version.webSocketDebuggerUrl);
          if (Number(endpoint.port) === port && (expectedPath === void 0 || endpoint.pathname === expectedPath)) return version;
        }
      } catch {
      }
      await sleep(50);
    }
    throw new Error("pilot: browser did not expose its own debugging endpoint in time");
  }
  async newTab(port, url) {
    const res = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, { method: "PUT" });
    if (!res.ok) throw new Error(`pilot: could not create tab (http ${res.status})`);
    const tab = await res.json();
    let endpoint = null;
    try {
      endpoint = new URL(tab?.webSocketDebuggerUrl);
    } catch {
    }
    if (endpoint === null || !LOOPBACK_HOSTNAMES.has(endpoint.hostname) || Number(endpoint.port) !== port || !/^\/devtools\/page\/[A-Za-z0-9-]+$/.test(endpoint.pathname)) {
      throw new Error("pilot: browser returned a tab endpoint outside its own loopback DevTools port");
    }
    return tab;
  }
  async navigate(url) {
    await this.ensure();
    const cdp = this.cdp;
    const controller = new AbortController();
    const loading = this.waitForLoad(NAV_TIMEOUT_MS, controller.signal);
    try {
      const result = await cdp.call("Page.navigate", { url }, NAV_TIMEOUT_MS);
      if (result.errorText) throw new Error("pilot: navigation failed: " + result.errorText);
      await loading;
      if (this.cdp !== cdp || cdp.closed) throw new Error("pilot: browser closed during navigation");
    } finally {
      controller.abort();
    }
    this.url = url;
    this.title = await this.readTitle();
    this.note("nav", url);
    this.lastSnapshot = null;
    await this.captureShot();
    return this.snapshot();
  }
  async readTitle() {
    try {
      const { result } = await this.cdp.call("Runtime.evaluate", {
        expression: "document.title",
        returnByValue: true
      });
      return typeof result.value === "string" ? result.value : "";
    } catch {
      return "";
    }
  }
  /** Walk interactive elements and pin numbered refs on the page. */
  async snapshot() {
    await this.ensure();
    const { result } = await this.cdp.call("Runtime.evaluate", {
      expression: `JSON.stringify((() => {
        const text = document.body ? document.body.innerText : ''
        const links = Array.from(document.querySelectorAll('a')).slice(0, 50).map(a => ({
          t: (a.innerText || a.title || a.getAttribute('aria-label') || '').trim().slice(0, 80),
          h: a.href,
        })).filter(l => l.h)
        const selectors = 'a,button,input,textarea,select,summary,[role="button"],[role="link"],[role="textbox"],[role="checkbox"],[role="combobox"],[role="option"],[role="tab"]'
        const els = []
        const seen = new Set()
        for (const el of document.querySelectorAll(selectors)) {
          if (seen.has(el)) continue
          seen.add(el)
          const r = el.getBoundingClientRect()
          if (r.width === 0 && r.height === 0) continue
          const tag = el.tagName.toLowerCase()
          const label = (el.innerText || (el.type === 'password' ? '' : el.value) || el.getAttribute('aria-label') || el.title || el.name || el.placeholder || '').trim().slice(0, 100)
          els.push({ el, ref: els.length + 1, tag, type: el.getAttribute('type') || '', label, href: el.href || '' })
          if (els.length >= ${MAX_ELEMENTS}) break
        }
        window.__pilotEls = els
        return {
          title: document.title,
          url: location.href,
          text: text.slice(0, ${MAX_TEXT}),
          textLength: text.length,
          links,
          buttons: document.querySelectorAll('button').length,
          inputs: document.querySelectorAll('input,textarea,select').length,
          elements: els.map(({ el, ...d }) => d),
        }
      })())`,
      returnByValue: true
    }, NAV_TIMEOUT_MS);
    const data = JSON.parse(result.value);
    this.url = data.url;
    this.title = data.title;
    const changed = diffSnapshots(this.lastSnapshot, data);
    this.lastSnapshot = {
      url: data.url,
      title: data.title,
      textLength: data.textLength,
      elements: data.elements
    };
    return { ...data, changed };
  }
  /** Wait for the next load event or the timeout — lets navigations settle. Never rejects. */
  async waitForLoad(timeoutMs = 3e3, signal) {
    if (this.cdp === null) return;
    await this.cdp.once("Page.loadEventFired", timeoutMs, signal).catch(() => {
    });
  }
  /** Pause for async page content to settle. */
  async wait(ms) {
    const clamped = Math.max(0, Math.min(3e4, Math.round(ms)));
    await sleep(clamped);
    this.note("wait", `${clamped}ms`);
    return { ok: true, waited: clamped };
  }
  /**
   * Poll the live page until every supplied condition is true. This is more
   * reliable than sleeping blindly after an action on a JavaScript-heavy page.
   */
  async waitFor(options = {}) {
    await this.ensure();
    const text = typeof options.text === "string" && options.text.length > 0 ? options.text.slice(0, 2e3) : null;
    const selector = typeof options.selector === "string" && options.selector.length > 0 ? options.selector.slice(0, 1e3) : null;
    const urlIncludes = typeof options.urlIncludes === "string" && options.urlIncludes.length > 0 ? options.urlIncludes.slice(0, 2e3) : null;
    if (text === null && selector === null && urlIncludes === null) {
      return { ok: false, error: "provide at least one of text, selector, or urlIncludes" };
    }
    const timeoutMs = Math.max(0, Math.min(3e4, Math.round(options.timeoutMs ?? 1e4)));
    const pollMs = Math.max(50, Math.min(2e3, Math.round(options.pollMs ?? 250)));
    const startedAt = Date.now();
    const deadline = startedAt + timeoutMs;
    const label = [
      text !== null ? `text=${JSON.stringify(text)}` : "",
      selector !== null ? `selector=${JSON.stringify(selector)}` : "",
      urlIncludes !== null ? `urlIncludes=${JSON.stringify(urlIncludes)}` : ""
    ].filter(Boolean).join(", ");
    let last = null;
    while (true) {
      const { result, exceptionDetails } = await this.cdp.call("Runtime.evaluate", {
        expression: `(() => {
          const bodyText = document.body ? document.body.innerText : ''
          const el = ${selector === null ? "null" : `document.querySelector(${JSON.stringify(selector)})`}
          const rect = el ? el.getBoundingClientRect() : null
          const selectorVisible = Boolean(el && rect && rect.width > 0 && rect.height > 0)
          return {
            url: location.href,
            title: document.title,
            textMatched: ${text === null ? "true" : `bodyText.includes(${JSON.stringify(text)})`},
            selectorMatched: ${selector === null ? "true" : "selectorVisible"},
            urlMatched: ${urlIncludes === null ? "true" : `location.href.includes(${JSON.stringify(urlIncludes)})`},
          }
        })()`,
        returnByValue: true
      }, 1e4);
      if (exceptionDetails) return { ok: false, error: exceptionDetails.text ?? "wait condition failed" };
      last = result.value;
      this.url = last.url;
      this.title = last.title;
      if (last.textMatched && last.selectorMatched && last.urlMatched) {
        const waited = Date.now() - startedAt;
        this.note("waitFor", `${label} (${waited}ms)`);
        await this.captureShot();
        return { ok: true, waited, ...last };
      }
      if (Date.now() >= deadline) {
        return { ok: false, waited: Date.now() - startedAt, error: `timed out waiting for ${label}`, ...last };
      }
      await sleep(Math.min(pollMs, Math.max(1, deadline - Date.now())));
    }
  }
  /** Evaluate the same page conditions once, without waiting. */
  async assert(options = {}) {
    const result = await this.waitFor({ ...options, timeoutMs: 0 });
    if (result.ok) {
      this.note("assert", "passed");
      return result;
    }
    return {
      ...result,
      error: result.error?.startsWith("timed out waiting for") ? result.error.replace("timed out waiting for", "assertion failed:") : result.error
    };
  }
  async readUrl() {
    try {
      const { result } = await this.cdp.call("Runtime.evaluate", {
        expression: "location.href",
        returnByValue: true
      });
      return typeof result.value === "string" ? result.value : this.url;
    } catch {
      return this.url;
    }
  }
  async back() {
    await this.ensure();
    const settling = this.waitForLoad(3e3);
    await this.cdp.call("Runtime.evaluate", { expression: "history.back()" }, 1e4);
    await settling;
    await sleep(300);
    this.url = await this.readUrl();
    this.title = await this.readTitle();
    this.note("back", this.url);
    await this.captureShot();
    return { ok: true, url: this.url, title: this.title };
  }
  async reload() {
    await this.ensure();
    const settling = this.waitForLoad(8e3);
    await this.cdp.call("Page.reload", {}, 15e3);
    await settling;
    await sleep(300);
    this.url = await this.readUrl();
    this.title = await this.readTitle();
    this.note("reload", this.url);
    await this.captureShot();
    return { ok: true, url: this.url, title: this.title };
  }
  async click(target) {
    await this.ensure();
    const settling = this.waitForLoad(2500);
    const expression = typeof target === "number" ? `(() => {
          const entry = window.__pilotEls && window.__pilotEls[${target} - 1]
          if (!entry) return { ok: false, error: 'stale or unknown ref ' + ${JSON.stringify(String(target))} + ' \u2014 run pilot_snapshot for the current numbered list' }
          const el = entry.el
          el.scrollIntoView({ block: 'center' })
          el.click()
          return { ok: true, ref: ${target}, tag: el.tagName.toLowerCase(), text: (el.innerText || (el.type === 'password' ? '' : el.value) || '').slice(0, 120) }
        })()` : `(() => {
          const el = document.querySelector(${JSON.stringify(target)})
          if (!el) return { ok: false, error: 'no element matches selector' }
          el.scrollIntoView({ block: 'center' })
          el.click()
          return { ok: true, tag: el.tagName.toLowerCase(), text: (el.innerText || (el.type === 'password' ? '' : el.value) || '').slice(0, 120) }
        })()`;
    const { result, exceptionDetails } = await this.cdp.call("Runtime.evaluate", {
      expression,
      returnByValue: true
    });
    if (exceptionDetails) return { ok: false, error: exceptionDetails.text ?? "evaluate failed" };
    this.note("click", String(target));
    await settling;
    await sleep(300);
    this.url = await this.readUrl();
    this.title = await this.readTitle();
    await this.captureShot();
    return { ...result.value, url: this.url, title: this.title };
  }
  async type(target, text) {
    await this.ensure();
    const resolve = typeof target === "number" ? `(window.__pilotEls && window.__pilotEls[${target} - 1] && window.__pilotEls[${target} - 1].el) || null` : `document.querySelector(${JSON.stringify(target)})`;
    const expression = `(() => {
        const el = ${resolve}
        if (!el) return { ok: false, error: 'no element matches the given ref or selector \u2014 run pilot_snapshot first' }
        el.focus()
        const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(text)})
        el.dispatchEvent(new Event('input', { bubbles: true }))
        el.dispatchEvent(new Event('change', { bubbles: true }))
        return { ok: true }
      })()`;
    const { result, exceptionDetails } = await this.cdp.call("Runtime.evaluate", {
      expression,
      returnByValue: true
    });
    if (exceptionDetails) return { ok: false, error: exceptionDetails.text ?? "evaluate failed" };
    this.note("type", String(target) + " (" + text.length + " characters)");
    await this.captureShot();
    return result.value;
  }
  /**
   * Fill multiple controls by their user-facing label, aria-label, placeholder,
   * name, or id. Values stay inside the page and are never put in the action log.
   */
  async fill(fields) {
    await this.ensure();
    const requested = [];
    const failed = [];
    for (const field of Array.isArray(fields) ? fields.slice(0, MAX_FILL_FIELDS) : []) {
      if (typeof field?.label !== "string" || field.label.trim().length === 0 || typeof field?.value !== "string") {
        failed.push({ label: String(field?.label ?? ""), error: "each field needs a non-empty label and a string value" });
      } else {
        requested.push({ label: field.label.trim().slice(0, 500), value: field.value.slice(0, 2e4) });
      }
    }
    if (requested.length === 0) return { ok: false, filled: [], failed: failed.length > 0 ? failed : [{ label: "", error: "provide 1-20 fields" }] };
    const { result, exceptionDetails } = await this.cdp.call("Runtime.evaluate", {
      expression: `JSON.stringify((() => {
        const requested = ${JSON.stringify(requested)}
        const normalize = value => String(value || '').toLocaleLowerCase().replace(/\\s+/g, ' ').trim()
        const editable = el => {
          const tag = el.tagName.toLowerCase()
          if (tag === 'textarea' || tag === 'select') return !el.disabled && !el.readOnly
          if (tag !== 'input') return false
          const type = (el.type || 'text').toLocaleLowerCase()
          return !el.disabled && !el.readOnly && !['hidden', 'button', 'submit', 'reset', 'image', 'checkbox', 'radio', 'file'].includes(type)
        }
        const labelsFor = el => {
          const values = [el.getAttribute('aria-label'), el.getAttribute('placeholder'), el.name, el.id, el.autocomplete]
          for (const label of Array.from(el.labels || [])) values.push(label.textContent)
          for (const id of (el.getAttribute('aria-labelledby') || '').split(/\\s+/)) {
            if (id) values.push(document.getElementById(id)?.textContent)
          }
          return values.map(normalize).filter(Boolean)
        }
        const controls = Array.from(document.querySelectorAll('input, textarea, select')).filter(editable)
        const filled = []
        const failed = []
        for (const field of requested) {
          const wanted = normalize(field.label)
          let chosen = null
          let best = 0
          for (const control of controls) {
            for (const candidate of labelsFor(control)) {
              const score = candidate === wanted ? 3 : (candidate.includes(wanted) || wanted.includes(candidate) ? 1 : 0)
              if (score > best) {
                chosen = control
                best = score
              }
            }
          }
          if (!chosen) {
            failed.push({ label: field.label, error: 'no editable control matches this label' })
            continue
          }
          const tag = chosen.tagName.toLowerCase()
          if (tag === 'select') {
            const value = normalize(field.value)
            const option = Array.from(chosen.options).find(item => normalize(item.value) === value || normalize(item.textContent) === value)
            if (!option) {
              failed.push({ label: field.label, error: 'no select option matches this value' })
              continue
            }
            chosen.value = option.value
          } else {
            const proto = tag === 'textarea' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
            const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
            if (!setter) {
              failed.push({ label: field.label, error: 'this control does not support text entry' })
              continue
            }
            setter.call(chosen, field.value)
          }
          chosen.focus()
          chosen.dispatchEvent(new Event('input', { bubbles: true }))
          chosen.dispatchEvent(new Event('change', { bubbles: true }))
          filled.push({ label: field.label, tag, type: chosen.getAttribute('type') || '' })
        }
        return { filled, failed }
      })())`,
      returnByValue: true
    }, NAV_TIMEOUT_MS);
    if (exceptionDetails) return { ok: false, filled: [], failed: [...failed, { label: "", error: exceptionDetails.text ?? "form fill failed" }] };
    const outcome = JSON.parse(result.value);
    const allFailed = [...failed, ...outcome.failed];
    this.note("fill", `${outcome.filled.length} filled, ${allFailed.length} failed`);
    await this.captureShot();
    return { ok: allFailed.length === 0, filled: outcome.filled, failed: allFailed };
  }
  /** Upload existing absolute paths to an <input type=file> selected by ref or CSS. */
  async upload(target, paths) {
    await this.ensure();
    const files = Array.isArray(paths) ? paths.slice(0, MAX_UPLOAD_FILES) : [];
    if (files.length === 0) return { ok: false, error: "provide 1-10 absolute file paths" };
    let bytes = 0;
    for (const path of files) {
      if (typeof path !== "string" || !isAbsolute2(path)) return { ok: false, error: "every upload path must be absolute" };
      try {
        const info = await stat(path);
        if (!info.isFile()) return { ok: false, error: `not a regular file: ${path}` };
        bytes += info.size;
      } catch {
        return { ok: false, error: `cannot read file: ${path}` };
      }
    }
    if (bytes > MAX_UPLOAD_BYTES) return { ok: false, error: `upload is ${bytes} bytes (cap ${MAX_UPLOAD_BYTES})` };
    const resolve = typeof target === "number" ? `(window.__pilotEls && window.__pilotEls[${target} - 1] && window.__pilotEls[${target} - 1].el) || null` : `document.querySelector(${JSON.stringify(target)})`;
    const { result, exceptionDetails } = await this.cdp.call("Runtime.evaluate", {
      expression: `(() => { const input = ${resolve}; return input instanceof HTMLInputElement && input.type === 'file' ? input : null })()`,
      returnByValue: false
    });
    if (exceptionDetails) return { ok: false, error: exceptionDetails.text ?? "file input lookup failed" };
    if (!result.objectId) return { ok: false, error: "no file input matches the given ref or selector \u2014 run pilot_snapshot first" };
    try {
      await this.cdp.call("DOM.setFileInputFiles", { files, objectId: result.objectId }, NAV_TIMEOUT_MS);
    } catch (error) {
      return { ok: false, error: String(error.message ?? error) };
    }
    const verify = await this.cdp.call("Runtime.evaluate", {
      expression: `(() => { const input = ${resolve}; return input ? { count: input.files?.length || 0, names: Array.from(input.files || []).map(file => file.name) } : null })()`,
      returnByValue: true
    });
    const uploaded = verify.result.value ?? { count: 0, names: [] };
    this.note("upload", `${files.length} file(s) -> ${String(target)}`);
    await this.captureShot();
    return { ok: uploaded.count === files.length, count: uploaded.count, files: uploaded.names.length > 0 ? uploaded.names : files.map((path) => basename(path)) };
  }
  async press(key) {
    await this.ensure();
    const code = KEY_CODES[key] ?? key;
    const virtualKeyCode = KEY_VK[key] ?? 0;
    await this.cdp.call("Input.dispatchKeyEvent", {
      type: "rawKeyDown",
      key,
      code,
      windowsVirtualKeyCode: virtualKeyCode,
      nativeVirtualKeyCode: virtualKeyCode
    });
    if (key.length === 1) {
      await this.cdp.call("Input.dispatchKeyEvent", { type: "char", text: key, key });
    }
    await this.cdp.call("Input.dispatchKeyEvent", {
      type: "keyUp",
      key,
      code,
      windowsVirtualKeyCode: virtualKeyCode,
      nativeVirtualKeyCode: virtualKeyCode
    });
    this.note("key", key);
    await sleep(200);
    await this.captureShot();
    return { ok: true, key };
  }
  async captureShot() {
    if (this.cdp === null) return null;
    try {
      const shot = await this.cdp.call("Page.captureScreenshot", { format: "png" }, 15e3);
      this.lastShot = Buffer.from(shot.data, "base64");
      this.lastShotAt = Date.now();
      return this.lastShot;
    } catch (error) {
      this.note("warn", `screenshot failed: ${error.message}`);
      return this.lastShot;
    }
  }
  async evalJs(expression) {
    await this.ensure();
    const { result, exceptionDetails } = await this.cdp.call("Runtime.evaluate", {
      expression,
      returnByValue: true
    }, NAV_TIMEOUT_MS);
    if (exceptionDetails) return { ok: false, error: exceptionDetails.text ?? "evaluate failed" };
    let value = result.value;
    if (value === void 0) return { ok: true, value: void 0 };
    let text;
    try {
      text = JSON.stringify(value);
    } catch {
      text = String(value);
    }
    if (text !== void 0 && text.length > MAX_EVAL) text = `${text.slice(0, MAX_EVAL)}\u2026(truncated)`;
    return { ok: true, type: result.type, value, text };
  }
  /**
   * Download a resource (default: the current page) through the page's own
   * fetch — inherits cookies/session — and persist it to `path`.
   */
  async download(url, path) {
    await this.ensure();
    const target = url ?? this.url;
    if (!/^https?:\/\//.test(target)) return { ok: false, error: "url must be an http(s) URL" };
    const { result, exceptionDetails } = await this.cdp.call("Runtime.evaluate", {
      expression: `(async () => {
        try {
          const res = await fetch(${JSON.stringify(target)}, { credentials: 'include' })
          if (!res.ok) return { ok: false, error: 'http ' + res.status }
          const buf = await res.arrayBuffer()
          if (buf.byteLength > ${MAX_DOWNLOAD_BYTES}) return { ok: false, error: 'too large: ' + buf.byteLength + ' bytes (cap ${MAX_DOWNLOAD_BYTES})' }
          const bytes = new Uint8Array(buf)
          let bin = ''
          for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000))
          return { ok: true, base64: btoa(bin), bytes: buf.byteLength, type: res.headers.get('content-type') || '' }
        } catch (err) {
          return { ok: false, error: String(err && err.message || err) }
        }
      })()`,
      awaitPromise: true,
      returnByValue: true
    }, 9e4);
    if (exceptionDetails) return { ok: false, error: exceptionDetails.text ?? "evaluate failed" };
    const data = result.value;
    if (!data.ok) return data;
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, Buffer.from(data.base64, "base64"));
    this.note("download", `${target} -> ${path} (${data.bytes} bytes)`);
    return { ok: true, path, bytes: data.bytes, type: data.type };
  }
  async stop() {
    if (this.stopTask !== null) return this.stopTask;
    const task = this.stopBrowser();
    this.stopTask = task;
    try {
      return await task;
    } finally {
      if (this.stopTask === task) this.stopTask = null;
    }
  }
  /**
   * Ask the browser-level DevTools endpoint for its real OS pid. Chromium's
   * SystemInfo.getProcessInfo reports the browser process id, which is the OS
   * pid of the actual browser (not of a launcher that may have spawned it).
   * @returns the proven pid, or null when the platform/endpoint does not answer.
   */
  async discoverBrowserPid() {
    const devtools = this.devtools;
    if (devtools === null || this.port <= 0) return null;
    const url = "ws://127.0.0.1:" + devtools.port + devtools.path;
    return await new Promise((resolve) => {
      let settled = false;
      const done = (value) => {
        if (!settled) {
          settled = true;
          resolve(value);
        }
      };
      let ws;
      try {
        ws = new WebSocket(url);
      } catch {
        done(null);
        return;
      }
      const timer = setTimeout(() => {
        try {
          ws.close();
        } catch {
        }
        ;
        done(null);
      }, 3e3);
      timer.unref?.();
      ws.addEventListener("open", () => {
        try {
          ws.send(JSON.stringify({ id: 1, method: "SystemInfo.getProcessInfo" }));
        } catch {
          done(null);
        }
      });
      ws.addEventListener("message", (event) => {
        let message;
        try {
          message = JSON.parse(String(event.data));
        } catch {
          return;
        }
        if (message.id !== 1) return;
        clearTimeout(timer);
        try {
          ws.close();
        } catch {
        }
        const browser = Array.isArray(message.result?.processInfo) ? message.result.processInfo.find((info) => info?.type === "browser") : null;
        done(validPid(browser?.id) ? browser.id : null);
      });
      ws.addEventListener("error", () => {
        clearTimeout(timer);
        done(null);
      });
      ws.addEventListener("close", () => {
        clearTimeout(timer);
        done(null);
      });
    });
  }
  /**
   * What the recorded DevTools port currently serves: this launch's browser
   * ('ours'), a different browser that reused the port ('foreign'), or nothing
   * ('gone'). A foreign endpoint must never be closed as if it were ours.
   */
  async endpointState() {
    const devtools = this.devtools;
    if (devtools === null || this.port <= 0) return "gone";
    let res;
    try {
      res = await fetch("http://127.0.0.1:" + devtools.port + "/json/version", { signal: AbortSignal.timeout(800) });
    } catch (error) {
      const code = error?.cause?.code ?? error?.code;
      return code === "ECONNREFUSED" ? "gone" : "unverifiable";
    }
    if (!res.ok) return "unverifiable";
    let version;
    try {
      version = await res.json();
    } catch {
      return "unverifiable";
    }
    let endpoint;
    try {
      endpoint = new URL(version?.webSocketDebuggerUrl);
    } catch {
      return "unverifiable";
    }
    if (Number(endpoint.port) !== devtools.port) return "unverifiable";
    return endpoint.pathname === devtools.path ? "ours" : "foreign";
  }
  /**
   * Close the browser through its own browser-level DevTools endpoint. This is
   * the only reliable path when the spawned handle was a launcher that exited.
   * @returns {Promise<{closed: boolean, foreign?: boolean}>}
   */
  async closeOwnedBrowser() {
    const devtools = this.devtools;
    if (devtools === null) return { closed: true };
    const state = await this.endpointState();
    if (state === "gone") return { closed: true };
    if (state === "foreign") return { closed: false, foreign: true };
    if (state === "unverifiable") return { closed: false, unverifiable: true };
    const url = "ws://127.0.0.1:" + devtools.port + devtools.path;
    await new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };
      let ws;
      try {
        ws = new WebSocket(url);
      } catch {
        done();
        return;
      }
      const timer = setTimeout(() => {
        try {
          ws.close();
        } catch {
        }
        ;
        done();
      }, 3e3);
      timer.unref?.();
      ws.addEventListener("open", () => {
        try {
          ws.send(JSON.stringify({ id: 1, method: "Browser.close" }));
        } catch {
          done();
        }
      });
      ws.addEventListener("close", () => {
        clearTimeout(timer);
        done();
      });
      ws.addEventListener("error", () => {
        clearTimeout(timer);
        done();
      });
    });
    return { closed: true };
  }
  async stopBrowser() {
    this.stopping = true;
    const child = this.child;
    const dir = this.profileDir;
    this.cdp?.close();
    this.cdp = null;
    try {
      const close = await this.closeOwnedBrowser();
      if (close.foreign) {
        this.status = "error";
        this.lastError = "pilot: the recorded DevTools port now belongs to a different browser; refusing to close it and keeping the profile because termination cannot be verified";
        this.note("error", this.lastError);
        throw new Error(this.lastError);
      }
      if (close.unverifiable) {
        this.status = "error";
        this.lastError = "pilot: the browser DevTools endpoint could not be verified (HTTP error, malformed reply or timeout); keeping the profile and refusing to report a stopped browser";
        this.note("error", this.lastError);
        throw new Error(this.lastError);
      }
      if (child !== null) {
        if (process.platform === "win32" && validPid(child.pid)) {
          await new Promise((resolve) => {
            const killer = spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
            const timer = setTimeout(() => {
              killer.kill();
              resolve();
            }, 5e3);
            const done = () => {
              clearTimeout(timer);
              resolve();
            };
            killer.once("exit", done);
            killer.once("error", done);
          });
        } else if (validPid(child.pid)) {
          child.kill("SIGKILL");
        }
        for (let waited = 0; waited < 3e3 && child.exitCode === null && child.signalCode === null; waited += 50) await sleep(50);
        if (child.exitCode === null && child.signalCode === null && processIsAlive(child.pid)) {
          this.status = "error";
          this.lastError = "pilot: browser process did not stop; its profile was kept for a safe retry";
          this.note("error", this.lastError);
          throw new Error(this.lastError);
        }
        if (this.child === child) this.child = null;
      }
      let state = await this.endpointState();
      const deadline = Date.now() + 5e3;
      while (state !== "gone" && Date.now() < deadline) {
        await sleep(100);
        state = await this.endpointState();
      }
      if (state !== "gone") {
        this.status = "error";
        this.lastError = "pilot: browser DevTools endpoint could not be proven stopped (" + state + "); its profile was kept for a safe retry";
        this.note("error", this.lastError);
        throw new Error(this.lastError);
      }
      this.devtools = null;
      this.browserPid = null;
      const removed = dir === null || await this.releaseProfile(dir);
      this.status = "stopped";
      this.url = "";
      this.title = "";
      this.port = 0;
      this.lastSnapshot = null;
      this.lastShot = null;
      this.lastShotAt = 0;
      this.note("info", removed ? "browser stopped; profile removed" : "browser stopped; profile cleanup pending");
      return { stopped: true, profileRemoved: removed };
    } finally {
      this.stopping = false;
    }
  }
  /** Persist the current ownership proof into the profile marker. */
  async writeOwnerMarker(dir = this.profileDir) {
    if (dir === null) return;
    try {
      const path = join2(dir, PROFILE_OWNER);
      const owner = JSON.parse(await readFile(path, "utf8"));
      owner.browserPid = this.browserPid;
      owner.browserPidSource = this.browserPid === null ? "unknown" : this.browserPidSource;
      await writeFile(path, JSON.stringify(owner));
    } catch {
    }
  }
  /**
   * Drop unproven ownership from the marker so a dead launcher pid can never be
   * mistaken for the browser during a stale sweep. A pid already proven over
   * CDP is kept: a launcher exit is not evidence that the browser died.
   */
  async markBrowserUnknown(dir = this.profileDir) {
    if (dir === null || this.browserPidSource === "cdp") return;
    try {
      const path = join2(dir, PROFILE_OWNER);
      const owner = JSON.parse(await readFile(path, "utf8"));
      if (owner.browserPidSource === "cdp") return;
      owner.browserPid = null;
      owner.browserPidSource = "unknown";
      await writeFile(path, JSON.stringify(owner));
    } catch {
    }
  }
  /** Remove only the captured profile, never a replacement from a newer launch. */
  async releaseProfile(dir = this.profileDir) {
    if (dir === null) return true;
    liveProfileDirs.delete(dir);
    if (await removeProfileDir(dir, (type, msg) => this.note(type, msg))) {
      profileCleanupBacklog.delete(dir);
      if (this.profileDir === dir) this.profileDir = null;
      return true;
    }
    profileCleanupBacklog.set(dir, profileCleanupBacklog.get(dir) ?? 0);
    const retry = setTimeout(() => void gcStaleProfiles(), PROFILE_REMOVE_ATTEMPTS * PROFILE_REMOVE_BACKOFF_MS * 2);
    retry.unref?.();
    return false;
  }
  async dispose() {
    this.disposed = true;
    return this.withOp(() => this.stop());
  }
};
var PilotPool = class {
  constructor(pilotOptions = {}) {
    this.pilotOptions = pilotOptions;
    this.pilots = /* @__PURE__ */ new Map();
    this.retired = /* @__PURE__ */ new Map();
    this.pendingDisposals = /* @__PURE__ */ new Set();
    this.failures = /* @__PURE__ */ new Map();
    this.primary = null;
    this.panelSession = null;
  }
  for(sessionKey) {
    let pilot = this.pilots.get(sessionKey);
    if (pilot === void 0) {
      this.gc();
      if (this.pilots.size >= POOL_CAP) {
        throw new Error("pilot: all " + POOL_CAP + " browser sessions are busy; run pilot_close in an unused session and retry");
      }
      pilot = new Pilot(this.pilotOptions);
      this.pilots.set(sessionKey, pilot);
    }
    pilot.lastUsedAt = Date.now();
    this.primary = sessionKey;
    return pilot;
  }
  panelPilot() {
    const key = this.panelKey();
    if (key !== null) return this.pilots.get(key);
    return this.for("default");
  }
  /** The session currently shown in the cockpit, if the pool has one. */
  panelKey() {
    if (this.panelSession !== null && this.pilots.has(this.panelSession)) return this.panelSession;
    this.panelSession = null;
    if (this.primary !== null && this.pilots.has(this.primary)) return this.primary;
    return null;
  }
  /**
   * Pin the cockpit to a session, or pass "latest" to follow agent activity again.
   * Returns false rather than creating a browser for an unknown session.
   */
  selectPanelSession(sessionKey) {
    if (sessionKey === "latest") {
      this.panelSession = null;
      return true;
    }
    if (!this.pilots.has(sessionKey)) return false;
    this.panelSession = sessionKey;
    return true;
  }
  /** Lightweight session metadata for the cockpit switcher. */
  panelSessions() {
    const selected = this.panelKey();
    return [...this.pilots.entries()].sort((a, b) => b[1].lastUsedAt - a[1].lastUsedAt).map(([id, pilot]) => ({
      id,
      status: pilot.status,
      title: pilot.title,
      url: pilot.url,
      primary: id === this.primary,
      selected: id === selected
    }));
  }
  /**
   * Free one pool slot. A session that never launched a browser, or already
   * stopped one, is safe to drop at once; a live browser is evicted only when
   * no operation is in flight and it has been idle past the grace window.
   * @returns whether a slot was freed.
   */
  gc() {
    this.retryRetired();
    if (this.pilots.size < POOL_CAP) return true;
    const candidates = [...this.pilots.entries()].filter(([key2]) => key2 !== this.primary && key2 !== this.panelSession).filter(([, pilot2]) => pilot2.activeOps === 0);
    const lastUsed = (pilot2) => pilot2.lastUsedAt ?? 0;
    const cold = candidates.filter(([, pilot2]) => pilot2.child === null && pilot2.profileDir === null);
    const warm = candidates.filter(([, pilot2]) => pilot2.child !== null || pilot2.profileDir !== null).filter(([, pilot2]) => Date.now() - lastUsed(pilot2) >= EVICTION_GRACE_MS);
    const [key, pilot] = [...cold, ...warm].sort((a, b) => lastUsed(a[1]) - lastUsed(b[1]))[0] ?? [];
    if (key === void 0) return false;
    this.pilots.delete(key);
    if (key === this.panelSession) this.panelSession = null;
    this.retire(pilot);
    return true;
  }
  /** Retry every pilot whose stop failed earlier, without waiting for it again here. */
  retryRetired() {
    for (const pilot of [...this.retired.keys()]) this.retire(pilot);
  }
  /**
   * Dispose one pilot and keep it reachable until its stop actually succeeds.
   * The returned promise never rejects: a failure is recorded per pilot and
   * retried by the next gc()/disposeAll(); a pilot whose profile removal is
   * still pending is reported instead of being counted as fully cleaned.
   * @param pilot - the pilot to retire.
   * @returns a promise resolved with { pilot, removed } or { pilot, error }.
   */
  retire(pilot) {
    const existing = this.retired.get(pilot);
    if (existing?.task !== void 0 && existing?.task !== null) return existing.task;
    const entry = existing ?? { task: null };
    this.retired.set(pilot, entry);
    const task = Promise.resolve().then(() => pilot.dispose()).then(
      (value) => {
        this.failures.delete(pilot);
        const removed = value?.profileRemoved !== false;
        if (removed) {
          this.retired.delete(pilot);
        } else {
          entry.task = null;
        }
        return { pilot, removed };
      },
      (error) => {
        this.failures.set(pilot, error);
        entry.task = null;
        return { pilot, error };
      }
    );
    entry.task = task;
    this.pendingDisposals.add(task);
    task.then(() => this.pendingDisposals.delete(task));
    return task;
  }
  /**
   * Stop every browser this pool owns, including pilots retired earlier.
   * A stop that really fails rejects (the pilot stays reachable for a retry);
   * a profile that could not be removed yet resolves with cleanupPending.
   * @returns {Promise<{cleaned: number, cleanupPending: boolean, retained: number}>}
   */
  async disposeAll() {
    const pilots = [...this.pilots.values()];
    this.pilots.clear();
    this.primary = null;
    this.panelSession = null;
    for (const pilot of pilots) this.retire(pilot);
    for (const pilot of [...this.retired.keys()]) this.retire(pilot);
    const tasks = [...this.pendingDisposals];
    const results = await Promise.all(tasks);
    const failed = results.filter((result) => result.error !== void 0);
    const cleaned = results.filter((result) => result.error === void 0 && result.removed === true).length;
    const cleanupPending = results.some((result) => result.error === void 0 && result.removed === false);
    if (failed.length > 0) {
      const error = new AggregateError(failed.map((result) => result.error), "pilot: one or more browser sessions could not be stopped");
      error.cleanupPending = true;
      error.retained = this.retired.size;
      throw error;
    }
    return { cleaned, cleanupPending, retained: this.retired.size };
  }
};
var KEY_CODES = {
  Enter: "Enter",
  Tab: "Tab",
  Escape: "Escape",
  Backspace: "Backspace",
  ArrowUp: "ArrowUp",
  ArrowDown: "ArrowDown",
  ArrowLeft: "ArrowLeft",
  ArrowRight: "ArrowRight",
  PageUp: "PageUp",
  PageDown: "PageDown",
  Home: "Home",
  End: "End",
  Delete: "Delete",
  " ": "Space"
};
var KEY_VK = {
  Enter: 13,
  Tab: 9,
  Escape: 27,
  Backspace: 8,
  ArrowUp: 38,
  ArrowDown: 40,
  ArrowLeft: 37,
  ArrowRight: 39,
  PageUp: 33,
  PageDown: 34,
  Home: 36,
  End: 35,
  Delete: 46,
  " ": 32
};
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > 65536) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}
function sendJson(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(body);
}
function renderElements(elements, cap = 60) {
  const lines = (elements ?? []).slice(0, cap).map((el) => `[${el.ref}] <${el.tag}${el.type ? ` type="${el.type}"` : ""}> ${el.label || el.href || ""}`);
  const out = lines.join("\n");
  if ((elements ?? []).length > cap) return `${out}
\u2026(${elements.length - cap} more elements)`;
  return out;
}
function elementKey(el) {
  return `${el.tag}|${el.type ?? ""}|${el.label ?? ""}|${el.href ?? ""}`;
}
function diffSnapshots(prev, next) {
  if (prev === null) return null;
  const prevCounts = /* @__PURE__ */ new Map();
  for (const el of prev.elements ?? []) {
    const key = elementKey(el);
    prevCounts.set(key, (prevCounts.get(key) ?? 0) + 1);
  }
  const nextCounts = /* @__PURE__ */ new Map();
  for (const el of next.elements ?? []) {
    const key = elementKey(el);
    nextCounts.set(key, (nextCounts.get(key) ?? 0) + 1);
  }
  const added = [];
  const removed = [];
  for (const el of next.elements ?? []) {
    if (!prevCounts.has(elementKey(el))) added.push({ ref: el.ref, tag: el.tag, label: el.label ?? el.href ?? "", type: el.type ?? "" });
  }
  for (const el of prev.elements ?? []) {
    if (!nextCounts.has(elementKey(el))) removed.push({ tag: el.tag, label: el.label ?? el.href ?? "", type: el.type ?? "" });
  }
  return {
    urlChanged: prev.url !== next.url,
    titleChanged: prev.title !== next.title,
    textDelta: (next.textLength ?? 0) - (prev.textLength ?? 0),
    added: added.slice(0, 10),
    removed: removed.slice(0, 10)
  };
}
function renderChanged(changed) {
  if (changed === null || changed === void 0) return "no baseline yet (navigate first)";
  const parts = [
    `url: ${changed.urlChanged ? "CHANGED" : "same"}`,
    `title: ${changed.titleChanged ? "CHANGED" : "same"}`,
    `text: ${changed.textDelta >= 0 ? "+" : ""}${changed.textDelta} chars`,
    `elements: +${changed.added.length} added, -${changed.removed.length} removed`
  ];
  const out = parts.join(" | ");
  if (changed.added.length === 0 && changed.removed.length === 0) return out;
  const lines = [out];
  for (const el of changed.added.slice(0, 5)) {
    lines.push(`  + [${el.ref}] <${el.tag}${el.type ? ` type="${el.type}"` : ""}> ${(el.label || "").slice(0, 60)}`);
  }
  for (const el of changed.removed.slice(0, 5)) {
    lines.push(`  - <${el.tag}${el.type ? ` type="${el.type}"` : ""}> ${(el.label || "").slice(0, 60)}`);
  }
  return lines.join("\n");
}
async function saveScreenshot(pilot, path) {
  await pilot.ensure();
  const shot = await pilot.captureShot();
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, shot);
  return { ok: true, path, bytes: shot.length };
}
function apply(ctx, config = {}) {
  const rowConfig = config !== null && typeof config === "object" ? config : {};
  const pool = new PilotPool({
    headed: typeof rowConfig.headed === "boolean" ? rowConfig.headed : void 0,
    windowWidth: rowConfig.windowWidth,
    windowHeight: rowConfig.windowHeight,
    edgePath: rowConfig.edgePath
  });
  const webServer = ctx.webServer;
  if (webServer !== void 0) {
    ctx.effect(() => webServer.register({
      kind: "prefix",
      path: "/dsh-pilot",
      handler: async (req, res) => {
        const rejected = requestRejection(req);
        if (rejected !== null) {
          sendJson(res, rejected.status, { error: rejected.error });
          return;
        }
        const pathname = new URL(req.url ?? "/", "http://x").pathname;
        const suffix = pathname.slice("/dsh-pilot".length) || "/";
        const cockpitState = () => {
          const panelPilot = pool.panelPilot();
          return {
            ...panelPilot.state(),
            session: pool.panelKey() ?? "default",
            sessions: pool.pilots.size,
            sessionOptions: pool.panelSessions(),
            selectedSession: pool.panelSession ?? "latest"
          };
        };
        try {
          if (req.method === "GET" && suffix === "/state") {
            sendJson(res, 200, cockpitState());
          } else if (req.method === "GET" && suffix === "/shot.png") {
            const pilot = pool.panelPilot();
            if (pilot.lastShot === null) {
              res.writeHead(204, { "cache-control": "no-store" });
              res.end();
            } else {
              res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" });
              res.end(pilot.lastShot);
            }
          } else if (req.method === "POST" && suffix === "/select-session") {
            const body = JSON.parse(await readBody(req) || "{}");
            if (typeof body.session !== "string" || !pool.selectPanelSession(body.session)) {
              sendJson(res, 400, { error: 'session must be "latest" or a known session id' });
              return;
            }
            sendJson(res, 200, cockpitState());
          } else if (req.method === "POST" && suffix === "/start") {
            const pilot = pool.panelPilot();
            await pilot.withOp(() => pilot.ensure());
            sendJson(res, 200, cockpitState());
          } else if (req.method === "POST" && suffix === "/stop") {
            const pilot = pool.panelPilot();
            await pilot.withOp(() => pilot.stop());
            sendJson(res, 200, cockpitState());
          } else if (req.method === "POST" && suffix === "/navigate") {
            const pilot = pool.panelPilot();
            const body = JSON.parse(await readBody(req) || "{}");
            if (typeof body.url !== "string" || !/^https?:\/\//.test(body.url)) {
              sendJson(res, 400, { error: "url must be an http(s) URL" });
              return;
            }
            await pilot.withOp(() => pilot.navigate(body.url));
            sendJson(res, 200, cockpitState());
          } else {
            sendJson(res, 404, { error: "no such endpoint" });
          }
        } catch (error) {
          sendJson(res, error instanceof SyntaxError ? 400 : 500, { error: String(error.message ?? error) });
        }
      }
    }), "dsh-pilot: web routes");
  }
  const tools = ctx.tools;
  if (tools !== void 0) {
    const define = (nameValue, description, parameters, execute, render) => ({
      name: nameValue,
      description,
      parameters,
      timeoutMs: 6e4,
      output: {
        schema: { type: "object" },
        render(_args, value) {
          const blocks = render(value);
          return blocks.length > 0 ? blocks : [{ type: "text", text: JSON.stringify(value) }];
        }
      },
      async execute(args, exec) {
        if (exec?.signal?.aborted) throw new Error("aborted");
        return execute(args, exec);
      }
    });
    const obj = (properties, required = []) => ({
      type: "object",
      properties,
      required,
      additionalProperties: false
    });
    const str = (description) => ({ type: "string", description });
    const defs = [
      define(
        "pilot_open",
        "Open a URL in your session's controlled browser (launches a headless Edge/Chrome if needed). Returns a text snapshot: title, URL, visible text, links, and a numbered element list. Prefer this over web_fetch when the page needs JavaScript or interaction.",
        obj({ url: str("Full http(s) URL to open.") }, ["url"]),
        async (args, exec) => {
          const pilot = pool.for(exec.agent?.session?.id ?? "default");
          return pilot.withOp(() => pilot.navigate(args.url));
        },
        (value) => [{ type: "text", text: `[${value.title}](${value.url})
${value.text.slice(0, 1500)}

elements:
${renderElements(value.elements, 40)}` }]
      ),
      define(
        "pilot_snapshot",
        "Read the current page of your session's browser as text: title, URL, visible text (up to 8000 chars), links, a NUMBERED list of interactive elements, and a change summary versus the previous snapshot. Use the element numbers (refs) with pilot_click/pilot_type \u2014 never guess CSS selectors. Re-run after navigation; refs go stale when the page changes.",
        obj({}),
        async (_args, exec) => {
          const pilot = pool.for(exec.agent?.session?.id ?? "default");
          return pilot.withOp(() => pilot.snapshot());
        },
        (value) => [{ type: "text", text: `[${value.title}](${value.url})
${value.text.slice(0, 4e3)}${value.textLength > 4e3 ? `
\u2026(text truncated, ${value.textLength} chars total)` : ""}

changed:
${renderChanged(value.changed)}

elements:
${renderElements(value.elements)}` }]
      ),
      define(
        "pilot_diff",
        "Compare the current page of your session's browser against the previous snapshot and report ONLY what changed: URL/title changes, text length delta, and elements that appeared or disappeared. Use it after an action (click/type/press) to judge whether the action had the intended effect, without re-reading the whole page.",
        obj({}),
        async (_args, exec) => {
          const pilot = pool.for(exec.agent?.session?.id ?? "default");
          return pilot.withOp(() => pilot.snapshot());
        },
        (value) => [{ type: "text", text: renderChanged(value.changed) }]
      ),
      define(
        "pilot_click",
        "Click an element in your session's browser by its snapshot ref (number) or a CSS selector. Scrolls it into view first. Returns ok plus the clicked element tag/text and the new page title.",
        obj({
          ref: { type: "number", description: "Element ref from the numbered list in pilot_snapshot/pilot_open. Takes precedence over selector." },
          selector: str("CSS selector of the element to click (fallback when you have no ref).")
        }),
        async (args, exec) => {
          const pilot = pool.for(exec.agent?.session?.id ?? "default");
          const target = typeof args.ref === "number" ? args.ref : args.selector;
          if (target === void 0) throw new Error("provide ref or selector");
          return pilot.withOp(() => pilot.click(target));
        },
        (value) => [{ type: "text", text: value.ok ? `clicked ${value.ref !== void 0 ? `ref ${value.ref} ` : ""}<${value.tag}> "${value.text}" \u2014 title now: ${value.title}` : `click failed: ${value.error}` }]
      ),
      define(
        "pilot_type",
        "Type text into an input/textarea in your session's browser by snapshot ref (number) or CSS selector. Sets the value through the native setter and fires input/change events, so framework-managed forms (React/Vue) observe it.",
        obj({
          ref: { type: "number", description: "Element ref from the numbered list in pilot_snapshot/pilot_open. Takes precedence over selector." },
          selector: str("CSS selector of the input or textarea (fallback when you have no ref)."),
          text: str("Text to type.")
        }, ["text"]),
        async (args, exec) => {
          const pilot = pool.for(exec.agent?.session?.id ?? "default");
          const target = typeof args.ref === "number" ? args.ref : args.selector;
          if (target === void 0) throw new Error("provide ref or selector");
          return pilot.withOp(() => pilot.type(target, args.text));
        },
        (value) => [{ type: "text", text: value.ok ? "typed" : `type failed: ${value.error}` }]
      ),
      define(
        "pilot_fill",
        "Fill several text inputs, textareas, or selects by their human-facing label, aria-label, placeholder, name, or id. Use this for a normal form instead of calling pilot_type repeatedly. Values are applied through native setters with input/change events; file, checkbox, and radio inputs are intentionally excluded.",
        obj({
          fields: {
            type: "array",
            items: {
              type: "object",
              properties: {
                label: str("The user-facing field label, aria-label, placeholder, name, or id."),
                value: str("The text to enter, or the exact visible/value choice for a select.")
              },
              required: ["label", "value"],
              additionalProperties: false
            },
            description: "One to twenty fields to fill. Password values are accepted but never written to the action log."
          }
        }, ["fields"]),
        async (args, exec) => {
          const pilot = pool.for(exec.agent?.session?.id ?? "default");
          return pilot.withOp(() => pilot.fill(args.fields));
        },
        (value) => [{ type: "text", text: value.ok ? `filled ${value.filled.length} field(s): ${value.filled.map((field) => field.label).join(", ")}` : `filled ${value.filled.length} field(s); ${value.failed.length} failed: ${value.failed.map((field) => `${field.label || "field"} (${field.error})`).join("; ")}` }]
      ),
      define(
        "pilot_upload",
        "Upload one to ten existing files to a file input by its snapshot ref (number) or CSS selector. Paths must be absolute regular files and total upload size is capped at 100 MB. Upload only files the user has authorized for the current site.",
        obj({
          ref: { type: "number", description: "File-input ref from pilot_snapshot. Takes precedence over selector." },
          selector: str('CSS selector for an <input type="file"> (fallback when you have no ref).'),
          paths: { type: "array", items: { type: "string" }, description: "One to ten absolute file paths to upload." }
        }, ["paths"]),
        async (args, exec) => {
          const pilot = pool.for(exec.agent?.session?.id ?? "default");
          const target = typeof args.ref === "number" ? args.ref : args.selector;
          if (target === void 0) throw new Error("provide ref or selector");
          return pilot.withOp(() => pilot.upload(target, args.paths));
        },
        (value) => [{ type: "text", text: value.ok ? `uploaded ${value.count} file(s): ${value.files.join(", ")}` : `upload failed: ${value.error}` }]
      ),
      define(
        "pilot_press",
        "Press a keyboard key in your session's browser (Enter, Tab, Escape, Backspace, arrows, or a single character). Use Enter to submit forms, Tab to move focus.",
        obj({ key: str("Key to press, e.g. Enter.") }, ["key"]),
        async (args, exec) => {
          const pilot = pool.for(exec.agent?.session?.id ?? "default");
          return pilot.withOp(() => pilot.press(args.key));
        },
        (value) => [{ type: "text", text: `pressed ${value.key}` }]
      ),
      define(
        "pilot_back",
        "Go back to the previous page in your session's browser history. Returns the resulting URL and title once the page settles.",
        obj({}),
        async (_args, exec) => {
          const pilot = pool.for(exec.agent?.session?.id ?? "default");
          return pilot.withOp(() => pilot.back());
        },
        (value) => [{ type: "text", text: `back to [${value.title}](${value.url})` }]
      ),
      define(
        "pilot_reload",
        "Reload the current page in your session's browser. Returns the URL and title once the page settles.",
        obj({}),
        async (_args, exec) => {
          const pilot = pool.for(exec.agent?.session?.id ?? "default");
          return pilot.withOp(() => pilot.reload());
        },
        (value) => [{ type: "text", text: `reloaded [${value.title}](${value.url})` }]
      ),
      define(
        "pilot_wait",
        "Wait for the page to settle before the next action: async content, animations, or slow JavaScript. Takes milliseconds (1-30000, default 1000).",
        obj({ ms: { type: "number", description: "Milliseconds to wait (1-30000, default 1000)." } }),
        async (args, exec) => {
          const pilot = pool.for(exec.agent?.session?.id ?? "default");
          return pilot.withOp(() => pilot.wait(args.ms ?? 1e3));
        },
        (value) => [{ type: "text", text: `waited ${value.waited}ms` }]
      ),
      define(
        "pilot_wait_for",
        "Wait until all supplied page conditions are true: visible body text, a visible CSS selector, or part of the URL. Prefer this to a blind pilot_wait after an interaction on an asynchronous page.",
        obj({
          text: str("Optional visible page text that must appear."),
          selector: str("Optional CSS selector that must exist and be visible."),
          url_includes: str("Optional URL substring that must be present."),
          timeout_ms: { type: "number", description: "Maximum wait in milliseconds (0-30000, default 10000)." }
        }),
        async (args, exec) => {
          if (![args.text, args.selector, args.url_includes].some((value) => typeof value === "string" && value.length > 0)) {
            throw new Error("provide at least one of text, selector, or url_includes");
          }
          const pilot = pool.for(exec.agent?.session?.id ?? "default");
          return pilot.withOp(() => pilot.waitFor({
            text: args.text,
            selector: args.selector,
            urlIncludes: args.url_includes,
            timeoutMs: args.timeout_ms
          }));
        },
        (value) => [{ type: "text", text: value.ok ? `condition met after ${value.waited}ms: [${value.title}](${value.url})` : `wait failed after ${value.waited ?? 0}ms: ${value.error}` }]
      ),
      define(
        "pilot_assert",
        "Check immediately whether all supplied page conditions are true: visible body text, a visible CSS selector, or part of the URL. Use after pilot_wait_for or an action to verify the expected result.",
        obj({
          text: str("Optional visible page text that must be present."),
          selector: str("Optional CSS selector that must exist and be visible."),
          url_includes: str("Optional URL substring that must be present.")
        }),
        async (args, exec) => {
          if (![args.text, args.selector, args.url_includes].some((value) => typeof value === "string" && value.length > 0)) {
            throw new Error("provide at least one of text, selector, or url_includes");
          }
          const pilot = pool.for(exec.agent?.session?.id ?? "default");
          return pilot.withOp(() => pilot.assert({
            text: args.text,
            selector: args.selector,
            urlIncludes: args.url_includes
          }));
        },
        (value) => [{ type: "text", text: value.ok ? `assertion passed: [${value.title}](${value.url})` : `assertion failed: ${value.error}` }]
      ),
      define(
        "pilot_screenshot",
        "Capture a PNG screenshot of your session's browser page. Returns the absolute path to the saved file; a vision-capable model (or the user in the cockpit panel) can then view it.",
        obj({ path: str("Optional absolute path ending in .png; default is a timestamped file in the OS temp directory.") }),
        async (args, exec) => {
          const pilot = pool.for(exec.agent?.session?.id ?? "default");
          const target = args.path ?? join2(tmpdir(), `dsh-pilot-${Date.now()}.png`);
          return pilot.withOp(() => saveScreenshot(pilot, target));
        },
        (value) => [{ type: "text", text: `screenshot saved: ${value.path} (${value.bytes} bytes)` }]
      ),
      define(
        "pilot_eval",
        "Evaluate a JavaScript expression in your session's browser page and return the result as JSON. Use for reading state that is not in the text snapshot. The expression runs in page context.",
        obj({ expression: str("JavaScript expression to evaluate in the page.") }, ["expression"]),
        async (args, exec) => {
          const pilot = pool.for(exec.agent?.session?.id ?? "default");
          return pilot.withOp(() => pilot.evalJs(args.expression));
        },
        (value) => [{ type: "text", text: value.ok ? `type=${value.type} value=${value.text}` : `eval failed: ${value.error}` }]
      ),
      define(
        "pilot_download",
        "Download a resource (default: the current page URL) through the page's own fetch \u2014 it inherits cookies/session auth \u2014 and save it to disk. Default path is the session workspace with the URL basename; cap 20 MB. Use for PDFs/CSVs/files behind the current session.",
        obj({
          url: str("Optional http(s) URL; defaults to the current page."),
          path: str("Optional absolute target path; default is the session workspace + URL basename.")
        }),
        async (args, exec) => {
          const pilot = pool.for(exec.agent?.session?.id ?? "default");
          const target = args.url ?? pilot.url;
          let path = args.path;
          if (path === void 0) {
            let name2 = "";
            try {
              name2 = new URL(target).pathname.split("/").pop() ?? "";
            } catch {
            }
            if (name2 === "" || !/\.[A-Za-z0-9]{1,8}$/.test(name2)) name2 = `pilot-download-${Date.now()}`;
            const base = exec.agent?.session?.cwd ?? tmpdir();
            path = join2(base, name2);
          }
          return pilot.withOp(() => pilot.download(target, path));
        },
        (value) => [{ type: "text", text: value.ok ? `downloaded: ${value.path} (${value.bytes} bytes, ${value.type || "unknown type"})` : `download failed: ${value.error}` }]
      ),
      define(
        "pilot_close",
        "Stop and clean up your session's browser process. The next pilot_* call relaunches it automatically.",
        obj({}),
        async (_args, exec) => {
          const pilot = pool.for(exec.agent?.session?.id ?? "default");
          const result = await pilot.withOp(() => pilot.stop());
          return { ok: result.profileRemoved, status: pilot.status, cleanupPending: !result.profileRemoved };
        },
        (value) => [{ type: "text", text: value.cleanupPending ? "browser stopped; profile cleanup is pending and will be retried" : `browser stopped (${value.status}); profile removed` }]
      )
    ];
    for (const def of defs) {
      ctx.effect(() => tools.register(def), "dsh-pilot: tool " + def.name);
    }
  }
  ctx.effect(() => () => pool.disposeAll().catch((error) => {
    try {
      console.error("[dsh-pilot] browser pool cleanup failed: " + String(error?.message ?? error));
    } catch {
    }
  }), "dsh-pilot: browser pool cleanup");
}
export {
  Cdp,
  Pilot,
  PilotPool,
  apply,
  gcStaleProfiles,
  inject,
  name,
  saveScreenshot
};
//# sourceMappingURL=index.js.map
