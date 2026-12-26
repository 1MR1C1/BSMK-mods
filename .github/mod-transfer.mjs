// Runs inside GitHub Actions on the store repo (see mod-transfer.yml). Checks the mod's file again and changes
// who owns it, nothing else. Nobody looks at these by hand: it either goes through or it's turned down.
// Dry run on a PC: node mod-transfer.mjs --dry <event.json> <index.json>  (looks the new owner up on GitHub,
// writes nothing, posts nothing)
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { scanFile, saveScan, describe } from "./virus-scan.mjs";
import { scan } from "./code-scan.mjs";
import { owns, followRename, isBanned } from "./authors.mjs";

// store changes are saved under the owner, not the actions bot
const ME = { name: "1MR1C1", email: "gamerc7102002@gmail.com" };

const dry = process.argv[2] === "--dry";
const repo = process.env.GITHUB_REPOSITORY || "1MR1C1/BSMK-mods";
const token = process.env.GITHUB_TOKEN || "";
const webhook = process.env.DISCORD_WEBHOOK || "";
const api = "https://api.github.com";

const event = JSON.parse(readFileSync(dry ? process.argv[3] : process.env.GITHUB_EVENT_PATH, "utf8"));
const issue = event.issue;
const opener = issue.user.login;
const openerNum = issue.user.id;

function gh(path, method = "GET", body) {
  const headers = { Accept: "application/vnd.github+json", "User-Agent": "bsmk-mod-transfer" };
  if (token) headers.Authorization = `Bearer ${token}`;
  return fetch(api + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
}

function readRequest(body) {
  const a = body.indexOf("<!--BSMK"), b = body.indexOf("BSMK-->");
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(body.slice(a + 8, b).trim()); } catch { return null; }
}

async function readFile(file) {
  const r = await gh(`/repos/${repo}/contents/${file}`);
  if (!r.ok) throw new Error(`couldn't read ${file}: ${r.status}`);
  const j = await r.json();
  return { sha: j.sha, data: JSON.parse(Buffer.from(j.content, "base64").toString("utf8")) };
}

async function readIndex() {
  if (dry) return { sha: "dry", data: JSON.parse(readFileSync(process.argv[4], "utf8")) };
  return readFile("index.json");
}

// blocklist.json hides everything by an author, so a mod sent to one would just vanish for players
async function isBlocked(login) {
  if (dry) return false;
  const users = (await readFile("blocklist.json")).data.Users || [];
  return users.some(u => String(u).toLowerCase() === login.toLowerCase());
}

async function say(text, close, labels = []) {
  if (dry) { console.log(`[issue] ${text}${close ? " (close)" : ""} ${labels.join(",")}`); return; }
  await gh(`/repos/${repo}/issues/${issue.number}/comments`, "POST", { body: text });
  if (labels.length) await gh(`/repos/${repo}/issues/${issue.number}/labels`, "POST", { labels });
  if (close) {
    await gh(`/repos/${repo}/issues/${issue.number}`, "PATCH", { state: "closed", state_reason: "completed" });
    await gh(`/repos/${repo}/issues/${issue.number}/lock`, "PUT", { lock_reason: "resolved" });
  }
}

async function discord(title, lines) {
  const content = `**${title}**\n${lines.join("\n")}\n${issue.html_url}`.slice(0, 1990);
  if (dry) { console.log(`[discord] ${content}`); return; }
  if (!webhook) return;
  await fetch(webhook, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ content, allowed_mentions: { parse: [] } }),
  });
}

// the same checks an update gets, on the file players download right now. the milder finds (internet, registry)
// were already passed when the mod went live, so they're only mentioned
async function checkFile(mod) {
  const bad = [], notes = [];
  const dl = await fetch(mod.downloadUrl);
  if (!dl.ok) throw new Error(`couldn't download ${mod.id}: ${dl.status}`);
  const bytes = Buffer.from(await dl.arrayBuffer());
  const sha = createHash("sha256").update(bytes).digest("hex").toUpperCase();
  if (sha !== String(mod.sha256 || "").toUpperCase()) bad.push("it isn't the file the store checked");
  const pulled = dry ? [] : (await readFile("killed.json").catch(() => ({ data: {} }))).data.Mods || [];
  if (pulled.some(k => String(k.id).toLowerCase() === mod.id.toLowerCase())) bad.push("the store team pulled this mod");
  for (const f of scan(bytes)) (f.serious ? bad : notes).push("code " + f.text);
  const virus = await scanFile(bytes, sha);
  if (!dry) await saveScan(virus).catch(e => console.error(e));
  (virus.verdict === "infected" || virus.verdict === "suspicious" ? bad : notes).push("virus scan: " + describe(virus).join(" / "));
  return { sha: mod.sha256, bad, notes };
}

async function main() {
  const refuse = async (why, title = "Mod transfer refused") => {
    await say(`Nothing was changed: ${why}`, true, ["rejected"]);
    await discord(title, [`by ${opener}`, `• ${why}`]);
  };

  const wanted = readRequest(issue.body || "");
  // the name goes into a web address below, so only let through what a GitHub name can look like
  if (!wanted?.id || !/^[a-z\d](?:[a-z\d-]{0,38})$/i.test(String(wanted.to || "")))
    return refuse("couldn't read this transfer. Please send it again from the BSMK Launcher.");
  if (!dry && await isBanned(repo, token, opener, openerNum))
    return refuse("this account can't transfer mods on the BSMK store.");

  const u = await gh(`/users/${encodeURIComponent(wanted.to)}`);
  if (u.status === 404) return refuse(`there's no GitHub account called ${wanted.to}.`);
  if (!u.ok) throw new Error("couldn't look up the new owner: " + u.status);
  const to = await u.json();
  // the name could have changed hands since it was sent, the number can't
  if (to.type !== "User" || (wanted.toNum && Number(wanted.toNum) !== to.id))
    return refuse(`${wanted.to} isn't the account this transfer was made for. Send it again.`);
  if (await isBlocked(to.login) || (!dry && await isBanned(repo, token, to.login, to.id)))
    return refuse(`${to.login} can't own mods on the BSMK store.`);

  let checked = null;
  for (let attempt = 0; attempt < 5; attempt++) {
    const { sha, data: catalog } = await readIndex();
    const current = catalog.mods.find(m => m.id.toLowerCase() === String(wanted.id).toLowerCase());
    if (!current) return refuse(`there's no mod \`${wanted.id}\` on the store.`);
    followRename(catalog, opener, openerNum);
    if (!owns(current, opener, openerNum))
      return refuse(`only the mod's own author (${current.authorId}) can transfer it.`, `Mod transfer REFUSED — ${current.name}`);
    if (owns(current, to.login, to.id)) return refuse(`${current.name} already belongs to ${to.login}.`);

    // checked once per file, the retry only runs because index.json moved
    if (checked?.sha !== current.sha256) checked = await checkFile(current);
    if (checked.bad.length)
      return refuse(`the mod's file didn't pass the check: ${checked.bad.join("; ")}.`, `Mod transfer REFUSED — ${current.name}`);

    const theirs = catalog.mods.find(m => owns(m, to.login, to.id));
    const from = current.authorId;
    current.authorId = to.login;
    current.authorNum = to.id;
    current.author = theirs?.author || to.login;
    // that was the old owner's pick for their profile, the new one may have their own
    current.featured = false;
    current.updatedUtc = new Date().toISOString();
    catalog.updatedUtc = current.updatedUtc;
    if (dry) {
      console.log("[index] would write:", JSON.stringify({ id: current.id, author: current.author, authorId: current.authorId, authorNum: current.authorNum }));
    } else {
      const put = await gh(`/repos/${repo}/contents/index.json`, "PUT", {
        message: `store: ${current.id} moved from ${from} to ${to.login}`, author: ME, committer: ME,
        content: Buffer.from(JSON.stringify(catalog, null, 2)).toString("base64"),
        sha,
      });
      // 409 = something else wrote index.json since we read it. read again and redo.
      if (put.status === 409) continue;
      if (!put.ok) throw new Error("couldn't write index.json: " + put.status + " " + await put.text());
    }
    await say(`Done, ${current.name} now belongs to ${to.login}. It can take a few minutes to show in everyone's launcher.`, true, ["applied"]);
    await discord(`Mod transferred — ${current.name}`, [`${from} → ${to.login}`, ...checked.notes.map(n => "ℹ " + n)]);
    return;
  }
  throw new Error("index.json kept changing under us, gave up after 5 tries");
}

main().catch(async e => {
  console.error(e);
  try { await discord("Mod transfer FAILED", [String(e.message || e)]); } catch {}
  process.exit(1);
});
