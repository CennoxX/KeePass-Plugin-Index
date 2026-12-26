import { DOMParser } from "jsr:@b-fuze/deno-dom@0.1.56";
import { unzipSync, gunzipSync } from "npm:fflate@0.8.2";

async function main() {
  var sourceText = await fetch("https://keepass.info/plugins.html").then(i => i.text());
  var doc = new DOMParser().parseFromString(sourceText, "text/html");
  var plugins = extractPlugins(doc);
  plugins = await enrichPluginData(plugins);
  plugins = await keepUnreachable(plugins, "plugins.json");
  plugins = await addIcons(plugins, "icons");
  if (!plugins.length)
    throw new Error("No plugins found.");
  await Deno.writeTextFile("plugins.json", JSON.stringify(plugins.map(formatEntry), null, 2));
}

function extractPlugins(doc) {
  return [...doc.querySelectorAll(".tablebox")].filter(i => i.querySelector('img[alt="2.x"]') && i.getAttribute("id") != "testplugin" && !i.getAttribute("id").startsWith("convertto")).flatMap(i => {
    var id = i.getAttribute("id");
    var extMeta = i.querySelector(".extmeta");
    var description = i.querySelector("td").innerText.replace(extMeta?.innerText,"").replace(/\n\n+/g,"\n\n").trim();
    var idx = description.split("\n").findIndex(str => str.includes('['));
    if (idx != -1)
      description = description.split("\n").slice(0, idx - 1).join("\n");
    description = description?.replace(/(?<!\n)\n(?!\n)/g, " ").replace(/\n\n/g, "\n").trim();
    var el;
    var group = (el = doc.querySelector(`[href="#${id}"]`)) && (() => { while (el && !el.classList.contains('extindexgroup')) el = el.previousElementSibling; return el; })().innerText;
    if (i.querySelector("ul.withspc"))
      return getPluginLists(i, id, description, group);
    var title = i.querySelector("th").innerText.trim();
    var shortdescNode = doc.querySelector(`[href="#${id}"]~br`);
    var shortdesc = "";
    while((shortdescNode = shortdescNode?.nextSibling) && shortdescNode.nodeName != "BR") {shortdesc += shortdescNode.textContent.trim() + (shortdescNode.nodeType == 3 ?  " " : "")};
    shortdesc = shortdesc.trim();
    var authors = extMeta?.innerText.match(/Authors?:(.*?)\. Language/s)?.[1]?.replace(/\s+/g, " ").trim();
    authors = (authors?.match(/\([^,]*\)/) ? authors.match(/\(and /) ? authors.split(/ \(and |\)/) : authors.split(/, /) : authors?.split(/ \(|\)|, /))?.filter(i => i);
    var originalAuthor = getOriginalAuthor(i.querySelector("td"));
    if (originalAuthor && authors)
      authors = [originalAuthor];
    var language = (extMeta ? [...extMeta?.innerHTML.matchAll(/<img[^>]+alt="([^"]+)"/g)] : [])?.map(match => match?.[1]);
    var similar = [...i.querySelectorAll("td")].find(i => i.innerHTML.includes("<em>Similar plugin") || i.innerHTML.includes("<em>See also"));
    similar = similar ? [...similar.querySelectorAll("a")].map(i => i.getAttribute("href").split("#").pop()) : [];
    var note = [...i.querySelectorAll("td")].find(i => i.innerHTML.includes("<em>Note") || i.innerHTML.includes(`<em><span style="color: #BB0000;">Warning:`))?.innerText.replace("Note:", "").replace(" Warning: ", "").replace(/\n\n+/g,"\n\n").trim();
    var { sourceCode, download, website } = classifyLinks(i.querySelector("td"));
    var plugin = {id, title, shortdesc, authors, language, description, note, similar, group, sourceCode, download, website};
    var variants = getVariants(i.querySelector("td"), plugin);
    if (variants)
      return variants;
    return [plugin, ...getForks(i, id, title, language, description, note, similar, group, sourceCode, download)]}).filter(i => i.authors);
}

const KEY_ORDER = ["id", "title", "shortdesc", "authors", "language", "description", "note", "similar", "group", "sourceCode", "download", "website",
  "license", "discontinued", "updateUrl", "released", "version", "sha256", "pluginName", "icon"];

/** Entry as written to plugins.json: keys in a fixed order, version with four segments ("2.2" -> "2.2.0.0"). */
function formatEntry(plugin) {
  var keys = [...KEY_ORDER.filter(key => key in plugin), ...Object.keys(plugin).filter(key => !KEY_ORDER.includes(key))];
  var entry = Object.fromEntries(keys.map(key => [key, plugin[key]]));
  if (entry.version)
    entry.version = [...entry.version.split("."), "0", "0", "0"].slice(0, 4).join(".");
  return entry;
}

const formatUrl = (url) => url && !url.startsWith("http") ? "https://keepass.info/" + url : url;

/**
 * Collects the links of a plugin cell in document order, each with the text
 * label in front of it, e.g.
 * "Download 2.x plugin: <a>[v1.2 for KeePass 2.62 and higher]</a>".
 * A "Fork" section belongs to the fork (see getForks) and is skipped up to an
 * "Original" label, which keepass.info uses when the fork is listed first.
 */
function getCellLinks(cell) {
  var links = [], label = "", inFork = false;
  var walk = (node) => {
    for (var c of node.childNodes) {
      if (c.nodeType == 3) {
        if (c.textContent.trim()) {
          label = c.textContent.replace(/\s+/g, " ").trim();
          // A fork introduced as plain text ("Fork by X:") instead of <b>Fork</b>
          if (/^Fork by\b/.test(label))
            inFork = true;
        }
        continue;
      }
      if (c.nodeType != 1)
        continue;
      if (c.tagName == "B" && /Fork/.test(c.textContent)) {
        inFork = true;
        continue;
      }
      if (c.tagName == "B" && /Original/.test(c.textContent)) {
        inFork = false;
        label = "";
        continue;
      }
      if (c.getAttribute("class") == "extmeta")
        continue;
      if (c.tagName == "A") {
        var href = c.getAttribute("href");
        if (!inFork && href && !href.startsWith("#"))
          links.push({ href: formatUrl(href), text: c.textContent.replace(/\s+/g, " ").trim(), label });
        label = "";
        continue;
      }
      walk(c);
    }
  };
  walk(cell);
  return links;
}

/**
 * Author of the original plugin from an "Original by X:" label (used when
 * keepass.info lists a fork first; the author line then names both), or null.
 */
function getOriginalAuthor(cell) {
  var b = [...cell.querySelectorAll("b")].find(b => /^\s*Original\s*$/.test(b.textContent));
  var author = b?.nextSibling?.textContent?.replace(/\s+/g, " ").trim().replace(/^by\s+/, "").replace(/:$/, "").trim();
  return author || null;
}

const isPluginFileUrl = (u) => /\.(zip|plgx|dll)([?#]|\/download$|$)/i.test(u);

function classifyLinks(cell) {
  var links = getCellLinks(cell);
  var context = l => l.label + " " + l.text;
  // "Download plugin (including source code):" is still the plugin download
  var isPluginLabel = l => /download\b[^:]*plugin/i.test(l.label);
  var isSource = l => !isPluginLabel(l) && (/source|[-_ ]src\b/i.test(context(l)) || /[-_]source|[-_]src\b/i.test(l.href.split("/").pop()));
  var isOld = l => /1\.x|KeePass 1\./i.test(context(l)) && !/2\.x/i.test(context(l));
  var sourceCode = links.find(l => isSource(l) && (/download|\[source code\]/i.test(context(l)) || isPluginFileUrl(l.href)))?.href ?? null;
  var candidates = links.filter(l => !isSource(l) && !isOld(l));
  var download = candidates.find(l => /download\b[^:]*plugin|^download:?$|\[download\]/i.test(l.label) || /\[download\]/i.test(l.text))?.href
    ?? candidates.find(l => isPluginFileUrl(l.href) && !/help\/|\.html/i.test(l.href))?.href ?? null;
  // Neither [Website] nor a download: the first link of the section
  var website = links.find(l => /\[[^\]]*website[^\]]*\]/i.test(l.text))?.href ?? (download ? null : links[0]?.href) ?? null;
  return { sourceCode, download, website };
}

function getPluginLists(node, id, description, group){
  return [...node.querySelectorAll("ul.withspc > li")].filter(i => !i.querySelector('[alt="1.x"]'))
    .map(li => {
      var title = li.querySelector("b,strong")?.innerText.trim();
      var listId = id + title.toLowerCase().replace(/\W/g, "");
      var extMeta = li.querySelector(".extmeta");
      var authors = extMeta?.innerText.match(/Authors?:(.*?)\. Language/s)?.[1]?.replace(/\s+/g, " ").trim();
      authors = (authors?.match(/\([^,]*\)/) ? authors.match(/\(and /) ? authors.split(/ \(and |\)/) : authors.split(/, /) : authors?.split(/ \(|\)|, /))?.filter(i => i);
      var language = [...(extMeta?.innerHTML.matchAll(/<img[^>]+alt="([^"]+)"/g) || [])].map(match => match?.[1]);
      // No [Website]: the first link of the section
      var website = formatUrl([...li.childNodes].find(c => c.textContent?.includes("[Website") || c.textContent?.includes("Website]"))?.getAttribute("href")
        ?? [...li.childNodes].find(c => c.nodeType == 1 && c.tagName == "A" && !c.getAttribute("href")?.startsWith("#"))?.getAttribute("href") ?? null);
      var desc = li.innerText.replace(extMeta?.innerText, "").split("\n");
      var idx = desc.findIndex(str => str.includes('['));
      desc = desc.slice(2, idx - 1).join("\n");
      description = desc ? desc : description;
      description = description?.replace(/(?<!\n)\n(?!\n)/g, " ").replace(/\n\n/g, "\n").trim();
      return {id: listId, title, authors, language, website, description, group};
  });
}

function getForks(node, id, title, language, description, note, similar, group, sourceCode, download){
  return forkEntries(findForks(node.querySelector("td")), {id, title, language, description, note, similar, group});
}

/**
 * Fork labels in a cell, "<b>Fork</b> by X (details):" or plain text
 * "Fork by X:", each with the first link after it (the fork's website; not
 * the first link of the cell, which belongs to the original plugin).
 */
function findForks(container) {
  var forks = [];
  var walk = (node) => {
    for (var c of node.childNodes) {
      var label = null;
      if (c.nodeType == 1 && c.tagName == "B" && /Fork/.test(c.textContent))
        label = c.textContent + " " + (c.nextSibling?.nodeType == 3 ? c.nextSibling.textContent : "");
      else if (c.nodeType == 3 && /^\s*Fork by\b/.test(c.textContent))
        label = c.textContent;
      else if (c.nodeType == 1 && c.tagName != "A" && c.getAttribute("class") != "extmeta")
        walk(c);
      if (!label)
        continue;
      var info = label.replace(/\s+/g, " ").trim().replace(/^Fork\s*/, "").replace(/^by\s+/, "").replace(/:$/, "").trim().split(" (");
      var link = c.nextSibling;
      while (link && !(link.nodeType == 1 && link.tagName == "A"))
        link = link.nextSibling;
      forks.push({ name: info[0].trim(), extra: info[1]?.replace(")", "") ?? null, website: link?.getAttribute("href") ?? null });
    }
  };
  walk(container);
  return forks;
}

/** Entries for forks of a plugin; several forks are told apart by name. */
function forkEntries(forks, p) {
  var several = forks.length > 1;
  // A fork is a separate project: don't inherit the original's files.
  return forks.map(f => ({
    id: p.id + "_fork" + (several ? "_" + f.name.toLowerCase().replace(/\W/g, "") : ""),
    title: p.title + (several ? ` (fork by ${f.name})` : " (fork)"),
    authors: [f.name], language: p.language,
    description: p.description + (f.extra ? "\n" + f.extra : ""),
    note: p.note, similar: p.similar, group: p.group, sourceCode: null, download: null, website: f.website
  }));
}

/**
 * Several plugins in one entry, listed as "<li>For X: links</li>" (e.g. a
 * TrueCrypt and a VeraCrypt variant): one entry per item, with the item's
 * links, the authors whose note names X, and "A/B" in title and texts reduced
 * to X. The first item keeps the entry's id. Forks inside an item ("Fork by
 * Y:") get entries of their own. Returns null for an ordinary entry.
 */
function getVariants(cell, plugin) {
  var isVariant = li => /^For\b[^:\n]*:/.test(li.textContent.trim());
  var ul = [...cell.querySelectorAll("ul")].find(u => !u.classList.contains("withspc") && u.children.length > 1 && [...u.children].every(isVariant));
  if (!ul)
    return null;
  // "Name (note)" -> name and note, e.g. "Frédéric Bourqui (fork for VeraCrypt)"
  var people = (plugin.authors ?? []).map(a => { var m = a.match(/^(.*?)\s*\((.*)\)$/); return { name: (m ? m[1] : a).trim(), note: m ? m[2] : "" }; });
  return [...ul.children].flatMap((li, idx) => {
    var label = li.textContent.trim().match(/^For\s+([^:\n]*):/)[1].trim();
    var labelRe = new RegExp("\\b" + label.replace(/[.*+?^$|()[\]{}\\]/g, "\\$&") + "\\b", "i");
    var relabel = text => text && text.replace(/[^\s\/]+\/[^\s\/]+/g, pair => pair.split("/").some(part => labelRe.test(part)) ? label : pair);
    var forks = findForks(li);
    var forkNames = forks.map(f => f.name);
    var own = people.filter(p => !forkNames.includes(p.name));
    var authors = own.filter(p => labelRe.test(p.note)).map(p => p.name);
    var title = relabel(plugin.title);
    if (title == plugin.title)
      title += ` (${label})`;
    var description = relabel(plugin.description.split("\n").filter(l => !/^For\b[^:]*:$/.test(l.trim())).join("\n").trim());
    var { sourceCode, download, website } = classifyLinks(li);
    var entry = {...plugin, id: idx == 0 ? plugin.id : plugin.id + "_" + label.toLowerCase().replace(/\W/g, ""),
      title, shortdesc: relabel(plugin.shortdesc), authors: authors.length ? authors : own.map(p => p.name), description,
      sourceCode, download, website};
    return [entry, ...forkEntries(forks, entry)];
  });
}

/**
 * A website that is temporarily unreachable (timeout, connection error, 5xx)
 * must not drop a plugin's download: then the previous entry's download data
 * is kept, also if a request during the search for the download failed
 * (lookupFailed). A website that answers (even with 404) is trusted.
 * If the plugin file or the version file gave no answer (fileFailed,
 * versionFailed), see keepFileData.
 * If the GitHub API gave no data (noData, e.g. rate limit), all previous
 * values are kept that are missing now.
 */
async function keepUnreachable(plugins, previousFile) {
  var previous;
  try {
    previous = JSON.parse(await Deno.readTextFile(previousFile));
  } catch {
    previous = [];
  }
  var byId = new Map(previous.map(p => [p.id, p]));
  // An unreachable website could not be upgraded to https in this run
  var sameSite = (a, b) => a?.replace(/^http:/, "https:") == b?.replace(/^http:/, "https:");
  return await Promise.all(plugins.map(async plugin => {
    var old = byId.get(plugin.id);
    var lookupFailed = plugin.lookupFailed;
    delete plugin.lookupFailed;
    keepFileData(plugin, old);
    if (plugin.noData) {
      delete plugin.noData;
      // the file data only belongs to the previous download
      var keys = ["website", "sourceCode", "updateUrl", "license", "discontinued"];
      if (!plugin.download || plugin.download == old?.download)
        keys.push("download", "version", "sha256", "pluginName", "released");
      for (var key of keys)
        if (old?.[key] != null && plugin[key] == null)
          plugin[key] = old[key];
      if (old?.download && plugin.download == old.download)
        console.warn(`no GitHub data for ${plugin.id}: keeping previous values`);
      return plugin;
    }
    if (plugin.download || !old?.download || !sameSite(old.website, plugin.website) || !lookupFailed && await isReachable(plugin.website ?? old.download))
      return plugin;
    console.warn(`${lookupFailed ? "lookup failed" : "unreachable"} ${plugin.id}: keeping ${old.download}`);
    plugin.website = old.website;
    for (var key of ["download", "version", "sha256", "pluginName", "updateUrl", "released", "sourceCode", "license", "discontinued"])
      if (old[key] != null && plugin[key] == null)
        plugin[key] = old[key];
    return plugin;
  }));
}

/**
 * Keeps previous file data if the plugin file or the version file gave no
 * answer. Download, version, hash, name and date describe the same file, so
 * they are never mixed: without the plugin file all of them are taken from the
 * previous entry; without the version file its version is only kept if the
 * file is still the same.
 */
function keepFileData(plugin, old) {
  var { fileFailed, versionFailed, licenseFailed } = plugin;
  delete plugin.fileFailed;
  delete plugin.versionFailed;
  delete plugin.licenseFailed;
  if (!old)
    return;
  if ((fileFailed || licenseFailed) && (!plugin.license || plugin.license == "NOASSERTION"))
    plugin.license = old.license ?? plugin.license;
  if (fileFailed && old.download && old.sha256) {
    console.warn(`no plugin file for ${plugin.id}: keeping ${old.download} (${old.version})`);
    plugin.sourceCode = old.sourceCode ?? resolveUrl(plugin.sourceCode, plugin.version);
    for (var key of ["download", "version", "sha256", "pluginName", "released"])
      plugin[key] = old[key];
  } else if (versionFailed && old.version && plugin.sha256 == old.sha256 && resolveDownloadUrl(plugin) == resolveDownloadUrl(old)) {
    console.warn(`no version file for ${plugin.id}: keeping version ${old.version}`);
    // the placeholders in the URLs belong to the version
    plugin.sourceCode = old.sourceCode ?? resolveUrl(plugin.sourceCode, plugin.version);
    plugin.download = old.download;
    plugin.version = old.version;
    plugin.pluginName ??= old.pluginName;
  }
}

const ICON_BASE_URL = "https://raw.githubusercontent.com/CennoxX/KeePass-Plugin-Index/refs/heads/main/icons/";

/**
 * Icons from the repository: icons/icons.json names license and author per
 * plugin id, the image is icons/<id>.png. The URL and the SHA-256 of the file
 * go into plugins.json, so the attestation also covers the icons.
 */
async function addIcons(plugins, dir) {
  var list = JSON.parse(await Deno.readTextFile(`${dir}/icons.json`));
  var ids = new Set(plugins.map(p => p.id));
  for (var id of Object.keys(list))
    if (!ids.has(id))
      console.warn(`icon for unknown plugin ${id}`);
  return await Promise.all(plugins.map(async plugin => {
    var info = list[plugin.id];
    if (!info)
      return plugin;
    var bytes = await Deno.readFile(`${dir}/${plugin.id}.png`);
    var digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    plugin.icon = {
      file: ICON_BASE_URL + plugin.id + ".png",
      sha256: [...digest].map(b => b.toString(16).padStart(2, "0")).join(""),
      license: info.license,
      author: info.author
    };
    return plugin;
  }));
}

async function isReachable(url) {
  try {
    await fetchAnswer(url);
    return true;
  } catch {
    return false;
  }
}

/**
 * Replaces http:// addresses that the server itself redirects to the same
 * address with https://. Others stay as they are (e.g. invalid certificate).
 */
async function upgradeToHttps(plugin, keys) {
  await Promise.all(keys.filter(key => plugin[key]?.startsWith("http://")).map(async key => {
    var secure = new URL(plugin[key].replace(/^http:/, "https:"));
    try {
      var resp = await fetch(plugin[key], { headers: { "User-Agent": "KeePass-Plugin-Index catalog" }, signal: AbortSignal.timeout(20000) });
      await resp.body?.cancel();
      if (resp.ok && resp.url.split("#")[0] == secure.href.split("#")[0])
        plugin[key] = secure.href;
    } catch {
      // not available via https
    }
  }));
}

async function enrichPluginData(plugins) {
  await prefetchGitHubRepos(plugins);
  return await Promise.all(plugins.map(async (plugin) => {
    await upgradeToHttps(plugin, ["website", "sourceCode", "download"]);
    if (plugin.website?.includes("github") || plugin.sourceCode?.includes("github")) {
      try {
        plugin = await enrichGitHubData(plugin);
      } catch (e) {
        if (!(e instanceof GitHubApiError))
          throw e;
        // e.g. API rate limit: keep the previous data (see keepUnreachable)
        console.warn(`github ${plugin.id}: ${e.message}`);
        plugin.noData = true;
      }
    }
    else if (plugin.website?.includes("sourceforge.net/projects")) {
      try {
        plugin = await enrichSourceForgeData(plugin);
      } catch (e) {
        console.warn(`sourceforge ${plugin.id}: ${e.message}`);
        plugin.download = null;
        plugin.lookupFailed = true;
      }
    }
    else if (/bitbucket\.org|codeberg\.org/.test(plugin.website ?? "")) {
      try {
        plugin.download ??= await getRepoDownload(plugin.website);
      } catch (e) {
        console.warn(`repository ${plugin.id}: ${e.message}`);
        plugin.lookupFailed = true;
      }
    }
    if (!plugin.download) {
      try {
        plugin = await enrichFromOtherSources(plugin);
      } catch (e) {
        console.warn(`fallback ${plugin.id}: ${e.message}`);
        plugin.lookupFailed = true;
      }
      await upgradeToHttps(plugin, ["sourceCode", "download", "updateUrl"]);
    }
    plugin = await enrichVersionData(plugin);
    plugin = await enrichPluginName(plugin);
    plugin = finishVersionData(plugin);
    plugin = await enrichLicenseFromSource(plugin);
    return plugin;
  }));
}

// ---------------------------------------------------------------------------
// Fallbacks for entries without a download: links on the plugin's website.
// Every candidate file must contain a KeePass plugin.
// ---------------------------------------------------------------------------

const REPO_URL = /^https?:\/\/(?:www\.)?(github\.com|bitbucket\.org|codeberg\.org)\/([^/#?]+)\/([^/#?]+)|^https?:\/\/sourceforge\.net\/projects\/([^/#?]+)/i;

/** Throws if nothing was found and a request failed: a download may exist then. */
async function enrichFromOtherSources(plugin) {
  if (!plugin.website || /github\.com|sourceforge\.net/.test(plugin.website))
    return plugin;
  var candidates = await getLinksFromWebsite(plugin.website);
  var norm = s => (s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
  var keys = [norm(plugin.title.replace(/\(fork\)/i, "")), norm(plugin.id.replace(/_fork$/, ""))].filter(k => k.length >= 3);
  var related = u => keys.some(k => norm(decodeURIComponent(u)).includes(k));

  var error = null;
  var attempt = lookup => lookup.catch(e => { error ??= e; return null; });

  // Direct plugin files: those that look related to the plugin, or the only one
  var files = [...new Set(candidates.filter(u => isPluginFileUrl(u) && !/[-_ ]?(source|src)\b/i.test(u.split("/").pop())))];
  var preferred = files.filter(related);
  for (var url of (preferred.length ? preferred : files.length == 1 ? files : [])) {
    if (await attempt(isPluginDownload(url))) {
      plugin.download = url;
      return plugin;
    }
  }

  // Repositories: those that look related to the plugin, or the only one
  var repos = [...new Set(candidates.map(u => u.match(REPO_URL)?.[0]).filter(Boolean))];
  var preferredRepos = repos.filter(related);
  for (var repo of (preferredRepos.length ? preferredRepos : repos.length == 1 ? repos : [])) {
    var found = await attempt(getRepoDownload(repo, true));
    if (found?.download && await attempt(isPluginDownload(found.download))) {
      plugin.download = found.download;
      plugin.updateUrl ??= found.updateUrl;
      plugin.sourceCode ??= repo.includes("sourceforge.net") ? null : repo;
      return plugin;
    }
  }
  if (error)
    throw error;
  return plugin;
}

async function getLinksFromWebsite(website) {
  var resp = await fetchAnswer(website, 20000);
  if (!resp.ok || !/html/i.test(resp.headers.get("content-type") ?? ""))
    return [];
  var doc = new DOMParser().parseFromString(await resp.text(), "text/html");
  return [...doc.querySelectorAll("a[href]")].map(a => {
    try { return new URL(a.getAttribute("href"), resp.url).href; } catch { return null; }
  }).filter(u => u && /^https?:/.test(u))
    // MediaWiki links to the file description page; Special:FilePath serves the file
    .map(u => u.replace(/\/wiki\/(?:Datei|File|Bild|Image|Fichier|Archivo):([^/?#]+\.(?:zip|plgx|dll))$/i, "/wiki/Special:FilePath/$1"));
}

/**
 * Download URL of the newest plugin file in a repository (GitHub, Bitbucket,
 * Codeberg, SourceForge). With details, returns {download, updateUrl}.
 */
async function getRepoDownload(repoUrl, details = false) {
  var result = await getRepoDownloadPriv(repoUrl);
  return details ? result : result?.download ?? null;
}

async function getRepoDownloadPriv(repoUrl) {
  var m = repoUrl.match(REPO_URL);
  if (!m)
    return null;
  var pick = urls => {
    urls = urls.filter(u => !/[-_ .]?(source|src)\b/i.test(decodeURIComponent(u.split("/").pop())));
    return urls.find(u => /\.plgx$/i.test(u)) ?? urls.find(u => /\.dll$/i.test(u)) ?? urls.find(u => /\.zip$/i.test(u)) ?? null;
  };
  if (m[4]) {
    var sf = await enrichSourceForgeData({ website: `https://sourceforge.net/projects/${m[4]}/` });
    return sf.download && !sf.download.endsWith("/latest/download") ? { download: sf.download } : null;
  }
  var [, host, owner, repo] = m;
  repo = repo.replace(/\.git$/, "");
  if (/github/i.test(host)) {
    var gh = await enrichGitHubData({ website: `https://github.com/${owner}/${repo}` });
    return gh.download ? { download: gh.download, updateUrl: gh.updateUrl } : null;
  }
  if (/codeberg/i.test(host)) {
    var rel = await fetchAnswer(`https://codeberg.org/api/v1/repos/${owner}/${repo}/releases/latest`).then(r => r.ok ? r.json() : null);
    var c = pick(rel?.assets?.map(a => a.browser_download_url) ?? []);
    return c ? { download: c } : null;
  }
  var dls = await fetchAnswer(`https://api.bitbucket.org/2.0/repositories/${owner}/${repo}/downloads`).then(r => r.ok ? r.json() : null);
  var b = pick(dls?.values?.map(v => v.links?.self?.href).filter(Boolean) ?? []);
  return b ? { download: b } : null;
}

/** The server gave no answer (connection error, timeout, rate limit, 5xx): says nothing about the file. */
class NoAnswerError extends Error {}

/**
 * GET that throws NoAnswerError unless the server gives a complete answer (404
 * is one; timeout, connection error, rate limit and 5xx are not).
 */
async function fetchAnswer(url, timeout = 30000) {
  try {
    var resp = await fetch(url, { headers: { "User-Agent": "KeePass-Plugin-Index catalog" }, signal: AbortSignal.timeout(timeout) });
    // read here, as the connection may also break during the body
    var body = await resp.arrayBuffer();
  } catch (e) {
    throw new NoAnswerError(`${e.message} for ${url}`);
  }
  if (resp.status >= 500 || resp.status == 408 || resp.status == 429)
    throw new NoAnswerError(`HTTP ${resp.status} for ${url}`);
  var text = () => new TextDecoder().decode(body);
  return { ok: resp.ok, status: resp.status, url: resp.url, headers: resp.headers, arrayBuffer: () => body, text, json: () => JSON.parse(text()) };
}

/** fetchAnswer with a few retries (GitHub's CDN returns sporadic 5xx). */
async function fetchWithRetry(url, attempts = 3) {
  for (var i = 1; ; i++) {
    try {
      return await fetchAnswer(url, 60000);
    } catch (e) {
      if (i >= attempts)
        throw e;
    }
    await new Promise(r => setTimeout(r, 3000 * i * i));
  }
}

async function isPluginDownload(url) {
  var resp = await fetchAnswer(url, 60000);
  if (!resp.ok)
    return false;
  var bytes = new Uint8Array(await resp.arrayBuffer());
  try {
    return pluginsInFile(bytes, url).some(c => c.isPlugin);
  } catch {
    return false;
  }
}

/** The GitHub API gave no answer (rate limit, server error): no data, not a dead link. */
class GitHubApiError extends Error {}

// GitHub allows at most 100 concurrent requests; more are answered with a
// secondary rate limit. REST requests therefore wait for one of a few slots.
var gitHubSlots = 8;
var gitHubQueue = [];

/** JSON of a GitHub API request; 404 is an answer, other errors throw GitHubApiError. */
async function fetchGitHubApi(url) {
  if (gitHubSlots > 0)
    gitHubSlots--;
  else
    await new Promise(resolve => gitHubQueue.push(resolve));
  try {
    var pat = Deno.env.get("GITHUB_PAT");
    var resp = await fetch(url, { headers: pat ? { Authorization: `Bearer ${pat}` } : {} });
    if (!resp.ok && resp.status != 404) {
      await resp.body?.cancel();
      throw new GitHubApiError(`GitHub API ${resp.status} for ${url}`);
    }
    return await resp.json();
  } finally {
    var next = gitHubQueue.shift();
    if (next)
      next();
    else
      gitHubSlots++;
  }
}

/** "owner/repo" of a plugin's GitHub website or source code, or undefined. */
function gitHubRepoOf(plugin) {
  var githubRepo = plugin.website?.includes("github") ? plugin.website : plugin.sourceCode?.includes("github") ? plugin.sourceCode : undefined;
  if (!githubRepo)
    return undefined;
  var repo = githubRepo.replace(/^https:\/\/(?:www\.)?github\.com\/([^/]+\/[^/#]+).*$/, "$1");
  return repo.includes("github.io") ? repo.replace(/^https:\/\/([^.]+)\.github\.io\/([^/]+)\/?$/, "$1/$2") : repo;
}

/**
 * Repository data of the GraphQL prefetch, by lowercase "owner/repo", in the
 * shape of the REST answers: {full_name, default_branch, sha, license, archived, release}.
 */
var gitHubRepos = new Map();

/**
 * Fetches repository, license and latest release of all GitHub plugins with one
 * GraphQL query per 50 repositories instead of two REST requests each.
 * GraphQL needs a token; without one, or for a repository missing here (e.g.
 * renamed, or a failed query), enrichGitHubData asks the REST API.
 */
async function prefetchGitHubRepos(plugins) {
  var pat = Deno.env.get("GITHUB_PAT");
  if (!pat)
    return;
  var repos = [...new Set(plugins.map(gitHubRepoOf).filter(r => /^[\w.-]+\/[\w.-]+$/.test(r ?? "")))];
  for (var i = 0; i < repos.length; i += 50) {
    var part = repos.slice(i, i + 50);
    var query = "query {\n" + part.map((repo, j) => {
      var [owner, name] = repo.split("/");
      return `r${j}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) {
        nameWithOwner isArchived licenseInfo { spdxId } defaultBranchRef { name target { oid } }
        latestRelease { tagName name publishedAt releaseAssets(first: 100) { nodes { downloadUrl } } } }`;
    }).join("\n") + "\n}";
    try {
      var resp = await fetch("https://api.github.com/graphql", { method: "POST", headers: { Authorization: `Bearer ${pat}` }, body: JSON.stringify({ query }), signal: AbortSignal.timeout(60000) });
      if (!resp.ok)
        throw new Error(`HTTP ${resp.status}`);
      var { data } = await resp.json();
      part.forEach((repo, j) => {
        var d = data?.[`r${j}`];
        if (!d?.defaultBranchRef)
          return;
        gitHubRepos.set(repo.toLowerCase(), {
          full_name: d.nameWithOwner,
          default_branch: d.defaultBranchRef.name,
          sha: d.defaultBranchRef.target.oid,
          license: d.licenseInfo && { spdx_id: d.licenseInfo.spdxId },
          archived: d.isArchived,
          release: { tag_name: d.latestRelease?.tagName, name: d.latestRelease?.name, published_at: d.latestRelease?.publishedAt, assets: d.latestRelease?.releaseAssets.nodes.map(a => ({ browser_download_url: a.downloadUrl })) },
        });
      });
    } catch (e) {
      console.warn(`github graphql: ${e.message}, using REST for ${part.length} repositories`);
    }
  }
}

/** URL of a file on a branch, as the contents API's download_url gives it. */
const rawGitHubUrl = (repo, branch, path) => `https://raw.githubusercontent.com/${repo}/${branch}/${path.split("/").map(encodeURIComponent).join("/")}`;

/**
 * Path of the KeePass update file (".ver", "version.txt", ...) in a repository
 * tree. Files for prereleases, betas or tests (e.g. "version-prerelease.txt")
 * may sort before the stable one, so they are only taken if nothing else fits.
 */
function findUpdateFilePath(tree) {
  var candidates = tree.filter(i => i.type == "blob" && (/^(.*\.ver|(.*\.)?version|.*version.*\.(txt|info))$/i.test(i.path) || /Version$/.test(i.path)));
  var unstable = /(^|[^a-z])(pre-?releases?|previews?|betas?|alphas?|rc|nightly|snapshots?|canary|insiders?|dev|tests?)([^a-z]|$)/i;
  return (candidates.find(i => !unstable.test(i.path)) ?? candidates[0])?.path;
}

async function enrichGitHubData(plugin) {
  var repo = gitHubRepoOf(plugin);
  if (repo) {
    var prefetched = gitHubRepos.get(repo.toLowerCase());
    var { full_name, default_branch, sha, license, archived, release } = prefetched ?? await fetchGitHubApi(`https://api.github.com/repos/${repo}`);
    if (!default_branch)
    {
      // Only a missing repository is a dead link; a GitHub Pages site
      // (e.g. https://name.github.io/) is still a valid website.
      if (/^https:\/\/(www\.)?github\.com\//.test(plugin.website ?? ""))
        plugin.website = null;
      if (/^https:\/\/(www\.)?github\.com\//.test(plugin.sourceCode ?? ""))
        plugin.sourceCode = null;
      return plugin;
    }
    // SPDX id of the repository's license; NOASSERTION: a license file GitHub does not recognize
    plugin.license ??= license?.spdx_id ?? null;
    // an archived repository is no longer developed
    plugin.discontinued = archived === true;
    // canonical name, e.g. after a rename
    repo = full_name ?? repo;
    sha ??= (await fetchGitHubApi(`https://api.github.com/repos/${repo}/git/refs/heads/${default_branch}`)).object.sha;
    var { tree } = await fetchGitHubApi(`https://api.github.com/repos/${repo}/git/trees/${sha}?recursive=1`);
    var updateUrlPath = findUpdateFilePath(tree);
    if (updateUrlPath) {
      plugin.updateUrl = rawGitHubUrl(repo, default_branch, updateUrlPath);
    }
    if (!plugin.download) {
      release ??= await fetchGitHubApi(`https://api.github.com/repos/${repo}/releases/latest`);
      var browserDownloadUrls = release.assets?.map(i => i.browser_download_url);
      var zips = browserDownloadUrls?.filter(i => i.endsWith(".zip") && !/source|[-_.]src\b|extension/i.test(i.split("/").pop()));
      plugin.download = browserDownloadUrls?.find(i => i.endsWith(".plgx")) ?? browserDownloadUrls?.find(i => i.endsWith(".dll"))
        ?? zips?.find(i => /plugin/i.test(i.split("/").pop())) ?? zips?.[0];
      if (!plugin.download) {
        var filePath = tree.find(i => i.path.endsWith(".plgx"))?.path ?? tree.find(i => i.path.endsWith(".dll") && !i.path.match(/(^|\/)(References|KeePass|libs?|packages|artifacts|obj)\//i) && !i.path.match(/(^|\/)(KeePass|api-ms-win)[^/]*\.dll$/i))?.path;
        if (filePath) {
          plugin.download = rawGitHubUrl(repo, default_branch, filePath);
        }
      }
    }
    // publication date of the release the download belongs to
    if (new RegExp(`github\\.com/${repo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/releases/`, "i").test(plugin.download ?? "")) {
      release ??= await fetchGitHubApi(`https://api.github.com/repos/${repo}/releases/latest`);
      plugin.released ??= release.published_at?.slice(0, 10);
      // version of the latest release: from the tag ("v1.2", "release-1.2"), else its name
      plugin.releaseVersion = versionIn(release.tag_name) ?? versionIn(release.name);
    }
  }
  return plugin;
}

async function enrichSourceForgeData(plugin) {
  if (plugin.website?.includes("sourceforge.net/projects")) {
    plugin.download = plugin.website.replace(/\/?$/, "/") + "files/latest/download";
    plugin.license ??= await getSourceForgeLicense(plugin.website);
    var resp = await fetchAnswer(plugin.website.replace(/\/?$/, "/") + "rss?path=/").then(response => response.text());
    var doc = new DOMParser().parseFromString(resp, "text/html");
    // Newest plugin file (feed is newest first); skip source archives, since
    // "files/latest/download" may point to a readme or the source code.
    var urls = [...doc.querySelectorAll("[url]")].map(i => i.getAttribute("url"))
      .filter(u => !/source|(^|[^a-z0-9])src([^a-z0-9]|$)/i.test(decodeURIComponent(u.replace(/^.*?\/files\//, ""))));
    var file = urls.find(u => u.endsWith(".plgx/download")) ?? urls.find(u => u.endsWith(".dll/download")) ?? urls.find(u => u.endsWith(".zip/download"));
    if (file) {
      plugin.download = file;
      var pubDate = [...doc.querySelectorAll("[url]")].find(i => i.getAttribute("url") == file)?.closest("item")?.querySelector("pubdate")?.textContent;
      if (pubDate && !isNaN(Date.parse(pubDate)))
        plugin.released = new Date(pubDate).toISOString().slice(0, 10);
      // only for the link: the version comes from the plugin file
      plugin.linkVersion = versionIn(safeDecode(file.replace(/^.*?\/files\//, "")));
    }
  }
  return plugin;
}

/** SourceForge license names (project metadata) as SPDX ids */
const SOURCEFORGE_LICENSES = {
  "GNU General Public License version 2.0 (GPLv2)": "GPL-2.0",
  "GNU General Public License version 3.0 (GPLv3)": "GPL-3.0",
  "GNU Library or Lesser General Public License version 2.0 (LGPLv2)": "LGPL-2.0",
  "GNU Library or Lesser General Public License version 3.0 (LGPLv3)": "LGPL-3.0",
  "GNU Affero General Public License v3": "AGPL-3.0",
  "MIT License": "MIT",
  "BSD License": "BSD-3-Clause",
  "Apache License V2.0": "Apache-2.0",
  "Mozilla Public License 2.0 (MPL 2.0)": "MPL-2.0",
  "Mozilla Public License 1.1 (MPL 1.1)": "MPL-1.1",
  "Eclipse Public License": "EPL-1.0",
  "Microsoft Public License": "MS-PL",
  "Common Development and Distribution License": "CDDL-1.0",
  "Creative Commons Attribution License": "CC-BY-4.0",
  "Creative Commons Attribution Non-Commercial License V2.0": "CC-BY-NC-2.0",
  "zlib/libpng License": "Zlib",
  "Public Domain": "LicenseRef-PublicDomain"
};

/** License of a SourceForge project: SPDX id, the license name if unknown, or null. */
async function getSourceForgeLicense(website) {
  var project = website.match(/sourceforge\.net\/projects\/([^/#?]+)/)?.[1];
  if (!project)
    return null;
  try {
    var resp = await fetch(`https://sourceforge.net/rest/p/${project}`, { signal: AbortSignal.timeout(30000) });
    if (!resp.ok) {
      await resp.body?.cancel();
      return null;
    }
    var names = (await resp.json()).categories?.license?.map(l => l.fullname) ?? [];
    var ids = names.map(n => SOURCEFORGE_LICENSES[n] ?? n);
    return ids.length ? ids.join(" OR ") : null;
  } catch {
    return null;
  }
}

/**
 * Replaces every occurrence of the version in the file part of a URL by
 * placeholders, e.g. ".../files/v6.9.4/WebAutoType-v6.9.4.zip/download" ->
 * ".../files/v{major}.{minor}.{patch}/WebAutoType-v{major}.{minor}.{patch}.zip/download".
 * Host, project and repository names are left alone.
 */
function safeDecode(url) {
  if (!url)
    return url;
  try { return decodeURIComponent(url); } catch { return url; }
}

function templateVersion(url, version) {
  if (!url || !version)
    return url;
  var m = url.match(/^(.*?\/files\/|.*?\/releases\/(?:latest\/)?download\/|.*\/)(.*)$/);
  var prefix = m ? m[1] : "", rest = m ? m[2] : url;
  var template = version.split(".").map((num, i) => ["{major}", "{minor}", "{patch}", "{revision}"][i] || num).join(".");
  // only whole version numbers, not e.g. "1.0" inside "11.0.2"; an escape
  // like "%20" may directly precede the version
  var escaped = version.replace(/\./g, "\\.");
  return prefix + rest.replace(new RegExp(`(?:(?<=%[0-9A-Fa-f]{2})|(?<!\\d)(?<!\\d\\.))${escaped}(?!\\d|\\.\\d)`, "g"), template);
}

const versionIn = text => text?.match(/(\d+(\.\d+){1,3})/)?.[1];
// decoded, so "v.%201.0" does not read as "201.0"
const versionInUrl = url => versionIn(safeDecode(url));

var versionFiles = new Map();

/** Text of a version file, requested once per run. */
function fetchVersionFile(url) {
  if (!versionFiles.has(url))
    versionFiles.set(url, fetchWithRetry(url).then(resp => {
      if (!resp.ok)
        throw new Error(`HTTP ${resp.status} for ${url}`);
      return resp.text();
    }));
  return versionFiles.get(url);
}

/**
 * Version of the plugin, by the first source that has one:
 *  1. the plugin's entry in its version file (what KeePass' update check reads)
 *  2. the latest GitHub release (tag, else name), for a download from it
 *  3. the file version of the download (see getNameFromDownload), e.g. for
 *     keepass.info and SourceForge, whose file names often carry a release
 *     number that differs from the plugin's version
 *  4. the version in the download's file name (see finishVersionData)
 */
async function enrichVersionData(plugin) {
  if (versionInUrl(plugin.download) && plugin.download.includes("github.com")) {
    // A release tag ("/releases/download/v1.2/Plugin.dll") names the linked
    // release, not the file, and the link is moved to the latest release:
    // only a version in the file name describes the download.
    plugin.download = plugin.download.replace(/\/releases\/download\/[^/]+/, "/releases/latest/download");
  }
  plugin.linkVersion ??= versionInUrl(plugin.download);
  if (plugin.updateUrl) {
    try {
      // a version file may list several plugins: take the entry of this one
      var text = await fetchVersionFile(plugin.updateUrl);
      var entries = [...text.matchAll(/^\s*([^:\r\n]+?)\s*:\s*v?(\d+(?:\.\d+){1,3})\s*$/gm)].map(m => ({ name: m[1], isPlugin: true, version: m[2] }));
      plugin.version = pickCandidateObj(entries, plugin)?.version;
    } catch (e) {
      console.warn(`version file ${plugin.id}: ${e.message}`);
      plugin.versionFailed = e instanceof NoAnswerError;
    }
  }
  if (plugin.download?.includes("/releases/latest/download/"))
    plugin.version ??= plugin.releaseVersion;
  return plugin;
}

/**
 * Takes the file version if no other source had one, and builds the download
 * (and source) URL template from the version in the file name if it is the
 * plugin's version; otherwise the URL stays as it is ("Plugin-2.10.zip" with
 * file version 1.0).
 */
function finishVersionData(plugin) {
  var link = plugin.linkVersion;
  if (!plugin.version)
    plugin.version = (plugin.fileVersion && !(link && sameVersion(plugin.fileVersion, link))) ? plugin.fileVersion : link;
  if (link && sameVersion(plugin.version, link)) {
    if (link == versionInUrl(plugin.sourceCode))
      plugin.sourceCode = templateVersion(plugin.sourceCode, link);
    plugin.download = templateVersion(plugin.download, link);
  }
  delete plugin.linkVersion;
  delete plugin.releaseVersion;
  delete plugin.fileVersion;
  return plugin;
}

/** True if both name the same version, ignoring trailing ".0" ("1.2" = "1.2.0.0"). */
const sameVersion = (a, b) => (a ?? "").replace(/(\.0+)+$/, "") == (b ?? "").replace(/(\.0+)+$/, "");

// ---------------------------------------------------------------------------
// pluginName: the name KeePass shows for the installed plugin
// (FileVersionInfo.FileDescription = [assembly: AssemblyTitle]). It lets
// plugin managers match installed plugins to catalog entries deterministically.
// ---------------------------------------------------------------------------

const PLACEHOLDERS = ["major", "minor", "patch", "revision"];

async function enrichPluginName(plugin) {
  try {
    var name = await getNameFromDownload(plugin);
    name ??= await getNameFromUpdateUrl(plugin);
    if (name)
      plugin.pluginName = name;
  } catch (e) {
    console.warn(`pluginName ${plugin.id}: ${e.message}`);
  }
  return plugin;
}

const resolveDownloadUrl = plugin => resolveUrl(plugin.download, plugin.version);

/** URL with its version placeholders filled in, or null. */
function resolveUrl(url, version) {
  if (!url)
    return null;
  var hasTemplate = /\{(major|minor|patch|revision)\}/.test(url);
  if (hasTemplate && !version)
    return null;
  var parts = (version ?? "").split(".");
  return url.replace(/\{(major|minor|patch|revision)\}/g, (_, p) => parts[PLACEHOLDERS.indexOf(p)] ?? "0");
}

async function getNameFromDownload(plugin) {
  var url = resolveDownloadUrl(plugin);
  if (!url)
    return null;
  var resp = await fetchWithRetry(url).catch(e => {
    plugin.fileFailed = true;
    throw e;
  });
  if (!resp.ok)
    throw new Error(`HTTP ${resp.status} for ${url}`);
  var bytes = new Uint8Array(await resp.arrayBuffer());
  var candidates = pluginsInFile(bytes, url);
  if (candidates.length && !candidates.some(c => c.isPlugin)) {
    // e.g. a dependency picked from a repository without releases
    console.warn(`${plugin.id}: download is not a KeePass plugin, removed (${url})`);
    plugin.download = null;
    return null;
  }
  // SHA-256 of the file behind the download URL (for the catalog version),
  // so clients can verify their download.
  var digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  plugin.sha256 = [...digest].map(b => b.toString(16).padStart(2, "0")).join("");
  // without a release date from GitHub or SourceForge: the date in the file
  // (PLGX creation time, newest ZIP entry), else the server's file date
  var lastModified = resp.headers.get("last-modified");
  plugin.released ??= fileDate(bytes) ?? (lastModified && !isNaN(Date.parse(lastModified)) ? new Date(lastModified).toISOString().slice(0, 10) : null);
  // NOASSERTION (GitHub: license file not recognized) is replaced by a license found in the files
  if (!plugin.license || plugin.license == "NOASSERTION")
    plugin.license = licenseFromFile(bytes) ?? plugin.license;
  var picked = pickCandidateObj(candidates, plugin);
  // the file version (AssemblyFileVersion), as KeePass shows it
  plugin.fileVersion = picked?.version;
  return picked?.name ?? null;
}

/** Returns [{name, isPlugin}] for the plugin assemblies in a .plgx/.dll/.zip. */
function pluginsInFile(bytes, fileName) {
  if (isZip(bytes)) {
    var entries = unzipSync(bytes);
    var paths = Object.keys(entries).filter(p => !/(^|\/)(src|source|sources)\//i.test(p) && !/-source/i.test(p));
    var plgx = paths.filter(p => /\.plgx$/i.test(p));
    var list = plgx.length ? plgx : paths.filter(p => /\.dll$/i.test(p));
    return list.flatMap(p => pluginsInFile(entries[p], p));
  }
  if (isPlgx(bytes))
    return [nameFromPlgx(bytes)].filter(Boolean);
  if (isPe(bytes)) {
    var desc = readVersionString(bytes, "FileDescription");
    var product = readVersionString(bytes, "ProductName");
    var baseName = fileName.split(/[\/?#]/).filter(s => /\.dll$/i.test(s)).pop()?.replace(/\.dll$/i, "");
    var name = desc?.trim() || baseName;
    var version = readVersionString(bytes, "FileVersion")?.trim().match(/^\d+(\.\d+){0,3}/)?.[0] ?? null;
    return name ? [{ name, isPlugin: product?.trim() == "KeePass Plugin", version }] : [];
  }
  return [];
}

function pickCandidate(candidates, plugin) {
  return pickCandidateObj(candidates, plugin)?.name ?? null;
}

function pickCandidateObj(candidates, plugin) {
  if (!candidates.length)
    return null;
  // KeePass only loads assemblies whose product name is "KeePass Plugin".
  var plugins = candidates.filter(c => c.isPlugin);
  var list = plugins.length ? plugins : candidates;
  if (list.length == 1)
    return list[0];
  var norm = s => (s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
  var keys = [norm(plugin.title.replace(/\(fork\)/i, "")), norm(plugin.id.replace(/_fork$/, ""))];
  return list.find(c => keys.includes(norm(c.name))) ?? list.find(c => keys.some(k => k && norm(c.name).includes(k))) ?? list[0];
}

const isZip = b => b[0] == 0x50 && b[1] == 0x4B && b[2] == 0x03 && b[3] == 0x04;
const isPlgx = b => b[0] == 0x19 && b[1] == 0x07 && b[2] == 0xD9 && b[3] == 0x65;
const isPe = b => b[0] == 0x4D && b[1] == 0x5A;

function decodeText(bytes) {
  var text = new TextDecoder("utf-8").decode(bytes);
  if (text.includes("�"))
    text = new TextDecoder("windows-1252").decode(bytes);
  return text.replace(/^﻿/, "");
}

/**
 * PLGX: header (3 x uint32), then fields (uint16 type, uint32 size, data).
 * Type 2 = base file name, type 4 = file (nested fields: 1 = path, 2 = gzip data).
 */
function readPlgx(bytes) {
  var dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  var o = 12, baseName = null, files = [];
  while (o + 6 <= bytes.length) {
    var type = dv.getUint16(o, true), size = dv.getUint32(o + 2, true);
    var data = bytes.subarray(o + 6, o + 6 + size);
    o += 6 + size;
    if (type == 0)
      break;
    if (type == 2)
      baseName = new TextDecoder().decode(data);
    if (type == 4) {
      var i = 0, path = null, content = null;
      while (i + 6 <= data.length) {
        var t = dv.getUint16(data.byteOffset - bytes.byteOffset + i, true);
        var s = dv.getUint32(data.byteOffset - bytes.byteOffset + i + 2, true);
        var d = data.subarray(i + 6, i + 6 + s);
        i += 6 + s;
        if (t == 0) break;
        if (t == 1) path = new TextDecoder().decode(d);
        if (t == 2) content = d;
      }
      if (path && content)
        files.push({ path, content });
    }
  }
  return { baseName, files };
}

const readPlgxFile = f => decodeText(f.content[0] == 0x1F && f.content[1] == 0x8B ? gunzipSync(f.content) : f.content);

function nameFromPlgx(bytes) {
  var { baseName, files } = readPlgx(bytes);
  var read = readPlgxFile;
  // Like KeePass: a classic project compiles only its <Compile Include> items;
  // otherwise (SDK-style project) all source files are compiled, including
  // a generated obj/.../AssemblyInfo.cs.
  var normPath = p => p.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
  var csproj = files.find(f => /\.(cs|vb)proj$/i.test(f.path));
  var csprojText = csproj ? read(csproj) : "";
  // <Compile Include> paths are relative to the project file's folder
  var csprojDir = csproj ? normPath(csproj.path).replace(/[^/]*$/, "") : "";
  var compileItems = [...csprojText.matchAll(/<Compile\s+Include="([^"]+)"/gi)].map(m => csprojDir + normPath(m[1]));
  var sources = files.filter(f => /\.(cs|vb)$/i.test(f.path) && (compileItems.length ? compileItems.includes(normPath(f.path)) : true))
    .map(f => ({ path: f.path, text: read(f) }))
    .sort((a, b) => /assemblyinfo/i.test(b.path) - /assemblyinfo/i.test(a.path));
  // Attribute argument: a string literal or a constant (e.g. Settings.ProductName)
  var attr = (text, attrName) => {
    var m = text.match(new RegExp(`^\\s*[\\[<]\\s*assembly\\s*:\\s*(?:System\\.Reflection\\.)?${attrName}(?:Attribute)?\\s*\\(\\s*(?:"((?:[^"\\\\]|\\\\.)*)"|([A-Za-z_][\\w.]*))\\s*\\)`, "im"));
    if (!m)
      return undefined;
    if (m[1] != null)
      return m[1];
    var constName = m[2].split(".").pop();
    for (var s of sources) {
      var c = s.text.match(new RegExp(`\\bconst\\s+string\\s+${constName}\\s*=\\s*"((?:[^"\\\\]|\\\\.)*)"`))
        ?? s.text.match(new RegExp(`\\bConst\\s+${constName}\\s+As\\s+String\\s*=\\s*"([^"]*)"`, "i"));
      if (c)
        return c[1];
    }
    return undefined;
  };
  var title = undefined, product = undefined, fileVersion = undefined, asmVersion = undefined;
  for (var f of sources) {
    title ??= attr(f.text, "AssemblyTitle");
    product ??= attr(f.text, "AssemblyProduct");
    fileVersion ??= attr(f.text, "AssemblyFileVersion");
    asmVersion ??= attr(f.text, "AssemblyVersion");
  }
  // KeePass shows the file version; it defaults to the assembly version.
  // Wildcards ("1.0.*") are resolved at compile time, so they are useless here.
  var version = [fileVersion, asmVersion].find(v => v && /^\d+(\.\d+){0,3}$/.test(v.trim()))?.trim() ?? null;
  if (!title?.trim()) {
    // KeePass falls back to the assembly's file name
    title = csprojText.match(/<AssemblyName>([^<]+)<\/AssemblyName>/i)?.[1] || baseName;
  }
  return title ? { name: title.trim(), isPlugin: product == null || product.trim() == "KeePass Plugin", version } : null;
}

// ---------------------------------------------------------------------------
// license from the files: for plugins without license metadata (GitHub,
// SourceForge), from a license file or the license header of the sources in
// the download or the source archive.
// ---------------------------------------------------------------------------

const isLicenseFile = p => /(^|\/)(licen[cs]e|copying|gpl|lgpl)[^/]*$/i.test(p) && !/\.(cs|vb|dll|exe|png|ico)$/i.test(p);
const isSourceFile = p => /\.(cs|vb)$/i.test(p) && !/(^|\/)(obj|bin)\//i.test(p);

/** SPDX id of a license text (license file or source header), or null. */
function detectLicense(text) {
  var t = text.slice(0, 20000).replace(/\s+/g, " ");
  var version = (phrase) => t.slice(t.search(phrase)).slice(0, 600).match(/version (\d(?:\.\d)?)/i)?.[1];
  if (/GNU Affero General Public License/i.test(t))
    return "AGPL-3.0";
  if (/GNU (Lesser|Library) General Public License/i.test(t)) {
    var v = version(/GNU (Lesser|Library) General Public License/i);
    return v == "3" ? "LGPL-3.0" : v == "2.1" ? "LGPL-2.1" : v == "2" ? "LGPL-2.0" : null;
  }
  if (/GNU General Public License/i.test(t)) {
    var v = version(/GNU General Public License/i);
    return v == "3" ? "GPL-3.0" : v == "2" ? "GPL-2.0" : null;
  }
  if (/Mozilla Public License,? (v\.? ?|version )?2\.0/i.test(t))
    return "MPL-2.0";
  if (/Apache License,? Version 2\.0/i.test(t))
    return "Apache-2.0";
  if (/Microsoft Public License/i.test(t))
    return "MS-PL";
  if (/Permission is hereby granted, free of charge/i.test(t))
    return "MIT";
  if (/Redistribution and use in source and binary forms/i.test(t))
    return /Neither the name|name of the author may not be used/i.test(t) ? "BSD-3-Clause" : "BSD-2-Clause";
  if (/This is free and unencumbered software released into the public domain/i.test(t))
    return "Unlicense";
  if (/DO WHAT THE FUCK YOU WANT TO/i.test(t))
    return "WTFPL";
  // short forms, e.g. "licensed under GPLv2"
  var m = t.match(/\b(A|L)?GPL ?v?-?([23])(?:\.0)?\b/i);
  if (m)
    return (m[1] ?? "").toUpperCase() + "GPL-" + m[2] + ".0";
  return null;
}

/** Text files of a .zip/.plgx (nested PLGX included): license files and sources. */
function textFilesInFile(bytes, prefix = "") {
  if (isZip(bytes)) {
    var entries = unzipSync(bytes, { filter: f => f.originalSize < 4e6 && (isLicenseFile(f.name) || isSourceFile(f.name) || /\.(plgx|txt|md)$/i.test(f.name)) });
    return Object.entries(entries).flatMap(([path, data]) => /\.plgx$/i.test(path)
      ? textFilesInFile(data, prefix + path + "/")
      : isLicenseFile(path) || isSourceFile(path) ? [{ path: prefix + path, text: decodeText(data) }] : []);
  }
  if (isPlgx(bytes))
    return readPlgx(bytes).files.filter(f => isLicenseFile(f.path) || isSourceFile(f.path))
      .map(f => ({ path: prefix + f.path.replace(/\\/g, "/"), text: readPlgxFile(f) }));
  return [];
}

/**
 * License of a plugin file: the license file nearest to the top folder, else
 * the header of the file with the plugin class, else the license most source
 * headers in its folder and Properties/ name (other subfolders often hold
 * third-party code).
 */
function licenseFromFile(bytes) {
  var files;
  try {
    files = textFilesInFile(bytes);
  } catch {
    return null;
  }
  var depth = p => p.split("/").length;
  for (var f of files.filter(f => isLicenseFile(f.path)).sort((a, b) => depth(a.path) - depth(b.path))) {
    var license = detectLicense(f.text);
    if (license)
      return license;
  }
  var sources = files.filter(f => isSourceFile(f.path));
  var main = sources.find(f => /:\s*(KeePass\.Plugins\.)?Plugin\b|Inherits\s+(KeePass\.Plugins\.)?Plugin\b/.test(f.text));
  if (main) {
    var license = detectLicense(main.text.slice(0, 3000));
    if (license)
      return license;
    var dir = main.path.replace(/[^/]*$/, "");
    // its folder and Properties/ (AssemblyInfo.cs)
    sources = sources.filter(f => f.path.startsWith(dir) && /^(Properties\/)?[^/]*$/i.test(f.path.slice(dir.length)));
  }
  var counts = {};
  for (var f of sources) {
    var license = detectLicense(f.text.slice(0, 3000));
    if (license)
      counts[license] = (counts[license] ?? 0) + 1;
  }
  return Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

/** License from the source archive (e.g. "...-Source.zip" on keepass.info). */
async function enrichLicenseFromSource(plugin) {
  if ((plugin.license && plugin.license != "NOASSERTION") || !/\.zip([?#]|\/download$|$)/i.test(plugin.sourceCode ?? ""))
    return plugin;
  var url = resolveUrl(plugin.sourceCode, plugin.version);
  if (!url)
    return plugin;
  try {
    var resp = await fetchWithRetry(url);
    if (!resp.ok)
      return plugin;
    plugin.license = licenseFromFile(new Uint8Array(await resp.arrayBuffer())) ?? plugin.license;
  } catch (e) {
    console.warn(`license ${plugin.id}: ${e.message}`);
    plugin.licenseFailed = e instanceof NoAnswerError;
  }
  return plugin;
}

/** Creation date of a PLGX, or the newest entry date of a ZIP (YYYY-MM-DD), or null. */
function fileDate(bytes) {
  try {
    var dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (isPlgx(bytes)) {
      // header fields: type 6 = creation time (ISO 8601)
      for (var o = 12; o + 6 <= bytes.length;) {
        var type = dv.getUint16(o, true), size = dv.getUint32(o + 2, true);
        if (type == 0 || type == 3)
          break;
        if (type == 6) {
          var t = new TextDecoder().decode(bytes.subarray(o + 6, o + 6 + size));
          return isNaN(Date.parse(t)) ? null : new Date(t).toISOString().slice(0, 10);
        }
        o += 6 + size;
      }
      return null;
    }
    if (isZip(bytes)) {
      // central directory: end record (signature 0x06054b50) near the end
      var end = -1;
      for (var i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--)
        if (dv.getUint32(i, true) == 0x06054b50) { end = i; break; }
      if (end < 0)
        return null;
      var count = dv.getUint16(end + 10, true), p = dv.getUint32(end + 16, true), newest = null;
      for (var n = 0; n < count && p + 46 <= bytes.length && dv.getUint32(p, true) == 0x02014b50; n++) {
        var date = dv.getUint16(p + 14, true);
        var d = `${(date >> 9) + 1980}-${String((date >> 5) & 15).padStart(2, "0")}-${String(date & 31).padStart(2, "0")}`;
        if (date && (!newest || d > newest))
          newest = d;
        p += 46 + dv.getUint16(p + 28, true) + dv.getUint16(p + 30, true) + dv.getUint16(p + 32, true);
      }
      return newest;
    }
  } catch {}
  return null;
}

/** Reads a string (e.g. "FileDescription") from a PE file's version resource. */
function readVersionString(bytes, key) {
  var keyBytes = new Uint8Array([...key + "\0"].flatMap(c => [c.charCodeAt(0), 0]));
  var dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (var idx = indexOf(bytes, keyBytes, 6); idx != -1; idx = indexOf(bytes, keyBytes, idx + 2)) {
    // String structure: wLength, wValueLength, wType, szKey, padding, value
    var start = idx - 6;
    var wLength = dv.getUint16(start, true), wValueLength = dv.getUint16(start + 2, true), wType = dv.getUint16(start + 4, true);
    if (wType > 1 || wLength < 6 + keyBytes.length || wLength > 4096)
      continue;
    var valueStart = start + ((6 + keyBytes.length + 3) & ~3);
    var chars = [];
    for (var p = valueStart; p + 1 < bytes.length && chars.length < wValueLength; p += 2) {
      var c = dv.getUint16(p, true);
      if (c == 0) break;
      chars.push(c);
    }
    return String.fromCharCode(...chars);
  }
  return null;
}

function indexOf(haystack, needle, from) {
  outer: for (var i = from; i <= haystack.length - needle.length; i++) {
    for (var j = 0; j < needle.length; j++)
      if (haystack[i + j] != needle[j]) continue outer;
    return i;
  }
  return -1;
}

/** Version files (":\nName:1.2.3\n:") contain the name KeePass matches against. */
async function getNameFromUpdateUrl(plugin) {
  if (!plugin.updateUrl)
    return null;
  var text = await fetchVersionFile(plugin.updateUrl);
  var names = [];
  for (var line of text.replace(/\r/g, "").split("\n")) {
    line = line.trim();
    if (line == ":") { if (names.length) break; continue; }
    var m = line.match(/^([^:]+?)\s*:\s*v?\d+(\.\d+){0,3}\s*$/);
    if (m) names.push(m[1].trim());
  }
  return pickCandidate(names.map(name => ({ name, isPlugin: true })), plugin);
}

export { addIcons, pluginsInFile, pickCandidate, resolveDownloadUrl, enrichPluginName, enrichPluginData, getForks, extractPlugins, keepUnreachable, formatEntry };

if (import.meta.main)
  main();
