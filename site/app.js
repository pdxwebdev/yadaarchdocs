const state = { manifest: [], current: "overview", dark: true };
const DOCS_VERSION = "1.0.7";

const escapeHtml = (value) =>
  String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const renderer = new marked.Renderer();
renderer.code = function (codeOrToken, infostring) {
  const text =
    typeof codeOrToken === "object" ? codeOrToken.text : String(codeOrToken || "");
  const lang =
    typeof codeOrToken === "object"
      ? codeOrToken.lang || ""
      : String(infostring || "");
  if (String(lang).toLowerCase().startsWith("mermaid")) {
    return `<pre class="mermaid">${escapeHtml(text)}</pre>`;
  }
  return `<pre><code class="language-${escapeHtml(lang)}">${escapeHtml(text)}</code></pre>`;
};
marked.use({ renderer });

function applyTheme() {
  document.body.classList.toggle("light", !state.dark);
  document.getElementById("theme-toggle").textContent = state.dark
    ? "Light mode"
    : "Dark mode";
  localStorage.setItem("archdocs-theme", state.dark ? "dark" : "light");
}

function renderNav() {
  const nav = document.getElementById("nav");
  const query = (document.getElementById("search").value || "").toLowerCase();
  nav.innerHTML = "";
  for (const item of state.manifest) {
    if (query && !`${item.title} ${item.id}`.toLowerCase().includes(query)) continue;
    const link = document.createElement("a");
    link.href = `#${item.id}`;
    link.textContent = item.title;
    link.className = item.id === state.current ? "active" : "";
    nav.appendChild(link);
  }
}

async function loadPage(id) {
  const item = state.manifest.find((entry) => entry.id === id) || state.manifest[0];
  if (!item) return;
  state.current = item.id;
  window.location.hash = item.id;
  renderNav();
  document.getElementById("breadcrumb").textContent = item.title;
  const content = document.getElementById("content");
  content.innerHTML = "<p>Loading…</p>";
  const response = await fetch(`content/${item.file}?v=${DOCS_VERSION}`);
  if (!response.ok) {
    content.innerHTML = `<p>Failed to load ${escapeHtml(item.file)}</p>`;
    return;
  }
  const markdown = await response.text();
  content.innerHTML = marked.parse(markdown);
  for (const heading of content.querySelectorAll("h1, h2, h3")) {
    const slug = heading.textContent
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/(^-|-$)/g, "");
    heading.id = slug;
  }
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    theme: state.dark ? "dark" : "default",
    flowchart: { htmlLabels: true, curve: "basis" },
    sequence: { useMaxWidth: true, showSequenceNumbers: true },
  });
  try {
    await mermaid.run({ nodes: content.querySelectorAll(".mermaid") });
  } catch (error) {
    console.error("Mermaid render error", error);
  }
}

async function init() {
  const saved = localStorage.getItem("archdocs-theme");
  if (saved) state.dark = saved !== "light";
  applyTheme();
  const response = await fetch(`content/manifest.json?v=${DOCS_VERSION}`);
  state.manifest = await response.json();
  document.getElementById("theme-toggle").addEventListener("click", () => {
    state.dark = !state.dark;
    applyTheme();
    loadPage(state.current);
  });
  document.getElementById("search").addEventListener("input", renderNav);
  window.addEventListener("hashchange", () => {
    const id = window.location.hash.replace(/^#/, "");
    if (id && id !== state.current) loadPage(id);
  });
  const initial = window.location.hash.replace(/^#/, "") || state.manifest[0]?.id;
  await loadPage(initial);
}

init();
