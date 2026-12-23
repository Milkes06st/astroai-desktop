(() => {
  "use strict";

  const invoke = (cmd, args = {}) =>
    window.__TAURI__?.core?.invoke ? window.__TAURI__.core.invoke(cmd, args) : Promise.reject(new Error("Tauri API unavailable"));
  const listen = (evt, cb) =>
    window.__TAURI__?.event?.listen ? window.__TAURI__.event.listen(evt, cb) : Promise.resolve(() => {});

  const STORAGE_CHATS = "astroai_desktop_chats_v1";
  const STORAGE_SETTINGS = "astroai_desktop_settings_v1";
  const STORAGE_WORKSPACE = "astroai_desktop_workspace_v1";

  let chats = loadJson(STORAGE_CHATS, []);
  if (!chats.length) chats = [newChatObj()];
  let activeChatId = chats[0].id;
  let settings = Object.assign(
    { temp: 0.7, maxTokens: 1024, ctx: 8192, threads: 4, gpuLayers: 20, backend: "vulkan", thinking: true },
    loadJson(STORAGE_SETTINGS, {})
  );
  let llmEndpoint = "http://127.0.0.1:18432";
  let runningModel = null;
  let extProvider = loadJson("astroai_desktop_ext_provider_v1", null);
  let chatSearchQuery = "";
  let isGenerating = false;
  let abortCtrl = null;
  let currentMode = "chat";
  let workspacePath = localStorage.getItem(STORAGE_WORKSPACE) || "";
  let allowAllWriteInSession = false;
  let pendingAttachments = [];
  let taskCheckpoint = new Map();

  const PROMPT_PRESETS = {
    default: "",
    coding: "Отвечай как опытный инженер: сразу давай рабочий, минимальный и чистый код без лишней воды.",
    review: "Сфокусируйся на багах, безопасности, краевых случаях и производительности. Пиши конкретно по файлам и строкам.",
    tests: "Пиши компактные, детерминированные модульные тесты, покрывающие основной сценарий и краевые случаи.",
  };

  const AGENT_TOOLS = [
    {
      type: "function",
      function: {
        name: "list_files",
        description: "Список файлов и папок внутри рабочей папки проекта",
        parameters: {
          type: "object",
          properties: {
            subdir: { type: "string", description: "Подпапка (пусто для корня)" },
          },
        },
      },
    },
    {
      type: "function",
      function: {
        name: "read_file",
        description: "Прочитать текстовый файл с нумерацией строк",
        parameters: {
          type: "object",
          properties: {
            path: { type: "string", description: "Относительный путь к файлу" },
            start_line: { type: "number" },
            end_line: { type: "number" },
          },
          required: ["path"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "search_text",
        description: "Поиск подстроки по текстовым файлам проекта",
        parameters: {
          type: "object",
          properties: {
            query: { type: "string", description: "Текст для поиска" },
          },
          required: ["query"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "write_file",
        description: "Создать или полностью перезаписать файл",
        parameters: {
          type: "object",
          properties: {
            path: { type: "string" },
            content: { type: "string" },
          },
          required: ["path", "content"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "edit_file",
        description: "Точечная замена уникального фрагмента target на replacement в файле",
        parameters: {
          type: "object",
          properties: {
            path: { type: "string" },
            target: { type: "string" },
            replacement: { type: "string" },
          },
          required: ["path", "target", "replacement"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "run_command",
        description: "Выполнить команду PowerShell в корне рабочей папки",
        parameters: {
          type: "object",
          properties: {
            command: { type: "string" },
          },
          required: ["command"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "update_plan",
        description: "Обновить видимый пользователю план выполнения задачи (список шагов со статусом pending, in_progress, done)",
        parameters: {
          type: "object",
          properties: {
            steps: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  title: { type: "string" },
                  status: { type: "string" },
                },
                required: ["title", "status"],
              },
            },
          },
          required: ["steps"],
        },
      },
    },
  ];

  const AGENT_SYSTEM_PROMPT = `Ты — локальный ИИ-агент astroai, работающий внутри рабочей папки пользователя.
Отвечай кратко и по делу на языке пользователя.
У тебя есть инструменты: list_files, read_file, search_text, write_file, edit_file, run_command, update_plan.
Правила:
1. Для многошаговых задач сначала сформируй план через update_plan и отмечай шаги по ходу работы.
2. Сначала изучи файлы (list_files / search_text / read_file), потом вноси изменения.
3. Предпочитай edit_file вместо полной перезаписи через write_file.
4. После правки кода запусти проверку (сборку или тесты через run_command). Если есть ошибки — прочитай stderr, исправь и повтори.
5. Если модель не поддерживает native tool_calls, выведи вызов строго в формате:
<tool_call>{"name":"read_file","arguments":{"path":"README.md"}}</tool_call>
6. После выполнения задачи коротко сообщи, что изменено и проверено.`;

  // Chess state
  let board = new AstroEngine.Board(AstroEngine.START_FEN);
  let moveHistory = [];
  let playerIsWhite = true;
  let flipped = false;
  let diffDepth = 8;
  let diffMs = 500;
  let selectedSq = -1;
  let legalTargets = new Set();
  let legalFromSel = [];
  let hintUci = "";
  let chessThinking = false;
  let pendingPromo = null;
  let lastEvalWhiteCp = 0;

  const $ = (id) => document.getElementById(id);
  const GLYPH = { k: "♚", q: "♛", r: "♜", b: "♝", n: "♞", p: "♟" };
  const PCHAR = "PNBRQKpnbrqk";

  function loadJson(k, fb) {
    try { return JSON.parse(localStorage.getItem(k) || "null") ?? fb; } catch { return fb; }
  }
  function saveJson(k, v) { localStorage.setItem(k, JSON.stringify(v)); }
  function newChatObj() {
    return { id: crypto.randomUUID(), title: "Новый чат", messages: [] };
  }
  function activeChat() {
    return chats.find((c) => c.id === activeChatId) || chats[0];
  }
  function toast(msg) {
    const el = $("toast");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.add("hidden"), 2600);
  }
  function esc(s) {
    return String(s || "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  }

  // ---- View switching ----
  function showView(name) {
    $("view-chat").classList.toggle("active", name === "chat");
    $("view-chess").classList.toggle("active", name === "chess");
    if (name === "chess") initChessView();
  }

  // ---- Markdown + Math + Thinking (supports <think> and Gemma 4 <|channel>thought) ----
  function latexToReadable(raw) {
    let s = String(raw || "");
    s = s.replace(/\\frac\{([^{}]+)\}\{([^{}]+)\}/g, "($1)/($2)");
    s = s.replace(/\\sqrt\{([^{}]+)\}/g, "√($1)");
    s = s.replace(/\\(?:text|mathrm|mathbf|mathit|operatorname)\{([^{}]+)\}/g, "$1");
    s = s.replace(/\\times/g, "×").replace(/\\cdot/g, "·").replace(/\\div/g, "÷")
      .replace(/\\approx/g, "≈").replace(/\\neq/g, "≠").replace(/\\leq/g, "≤")
      .replace(/\\geq/g, "≥").replace(/\\pm/g, "±").replace(/\\infty/g, "∞")
      .replace(/\\pi/g, "π").replace(/\\alpha/g, "α").replace(/\\beta/g, "β")
      .replace(/\\,/g, " ");
    return s.trim();
  }

  function renderInline(text) {
    let s = esc(text);
    s = s.replace(/`([^`]+)`/g, '<code style="background:#1A1A1F;padding:1px 5px;border-radius:5px;color:#EBBF44;">$1</code>');
    s = s.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/\$([^$\n]+)\$/g, (_, m) => `<span class="math-inline">${latexToReadable(m)}</span>`);
    return s;
  }

  function renderAiHtml(raw) {
    let src = String(raw || "");
    let thinkHtml = "";
    const mThink = src.match(/<think>([\s\S]*?)(?:<\/think>|$)/i)
      || src.match(/<\|channel>thought([\s\S]*?)(?:<channel\|>|$)/i);
    if (mThink) {
      const th = mThink[1].trim();
      if (th) {
        thinkHtml = `<div class="think-card"><div class="think-head" onclick="this.parentElement.classList.toggle('open')"><span>Мысли модели</span><span>Показать</span></div><div class="think-body">${esc(th)}</div></div>`;
      }
      src = src
        .replace(/<think>[\s\S]*?(?:<\/think>|$)/i, "")
        .replace(/<\|channel>thought[\s\S]*?(?:<channel\|>|$)/i, "")
        .trim();
    }

    const parts = [];
    const lines = src.replace(/\r\n/g, "\n").split("\n");
    let i = 0;
    while (i < lines.length) {
      const t = lines[i].trim();
      if (!t) { i++; continue; }
      if (t.startsWith("```")) {
        const lang = t.slice(3).trim() || "code";
        const buf = [];
        i++;
        while (i < lines.length && !lines[i].trim().startsWith("```")) { buf.push(lines[i]); i++; }
        i++;
        const code = buf.join("\n");
        let svgPreview = "";
        if (lang.toLowerCase() === "svg" && code.includes("<svg")) {
          svgPreview = `<div style="padding:12px;background:#131316;text-align:center"><img alt="SVG" style="max-width:100%;max-height:260px" src="data:image/svg+xml;charset=utf-8,${encodeURIComponent(code)}" /></div>`;
        }
        parts.push(`<div class="code-card"><div class="code-head"><span>${esc(lang)}</span><span style="cursor:pointer" onclick="navigator.clipboard.writeText(this.closest('.code-card').querySelector('pre').innerText)">Копировать</span></div>${svgPreview}<pre>${esc(code)}</pre></div>`);
        continue;
      }
      if (t.startsWith("$$")) {
        const buf = [t.slice(2)];
        if (buf[0].endsWith("$$")) {
          parts.push(`<div class="math-block">${esc(latexToReadable(buf[0].slice(0, -2)))}</div>`);
          i++; continue;
        }
        i++;
        while (i < lines.length && !lines[i].trim().endsWith("$$")) { buf.push(lines[i]); i++; }
        if (i < lines.length) { buf.push(lines[i].trim().slice(0, -2)); i++; }
        parts.push(`<div class="math-block">${esc(latexToReadable(buf.join(" ")))}</div>`);
        continue;
      }
      const hm = t.match(/^(#{1,3})\s+(.+)/);
      if (hm) {
        const lv = hm[1].length;
        parts.push(`<h${lv}>${renderInline(hm[2])}</h${lv}>`);
        i++; continue;
      }
      parts.push(`<p>${renderInline(lines[i])}</p>`);
      i++;
    }
    return thinkHtml + parts.join("");
  }

  // ---- Chat rendering ----
  function renderChatList() {
    const list = $("chat-list");
    list.innerHTML = "";
    const q = chatSearchQuery.trim().toLowerCase();
    const visible = q ? chats.filter((c) => (c.title || "").toLowerCase().includes(q)) : chats;
    visible.forEach((c) => {
      const btn = document.createElement("button");
      btn.className = "chat-item" + (c.id === activeChatId ? " active" : "");
      const titleSpan = document.createElement("span");
      titleSpan.className = "chat-item-title";
      titleSpan.textContent = c.title;
      titleSpan.ondblclick = (e) => {
        e.stopPropagation();
        const next = prompt("Новое название чата:", c.title);
        if (next && next.trim()) {
          c.title = next.trim().slice(0, 60);
          saveJson(STORAGE_CHATS, chats);
          renderChatList();
          if (c.id === activeChatId) $("chat-title").textContent = c.title;
        }
      };
      btn.appendChild(titleSpan);
      btn.onclick = () => {
        activeChatId = c.id;
        if (c.workspace) {
          workspacePath = c.workspace;
          $("workspace-path").textContent = workspacePath;
        }
        if (c.mode) setMode(c.mode);
        renderChatList();
        renderMessages();
        showView("chat");
      };
      if (chats.length > 1) {
        const del = document.createElement("span");
        del.className = "chat-del";
        del.textContent = "Удалить";
        del.onclick = (e) => {
          e.stopPropagation();
          chats = chats.filter((x) => x.id !== c.id);
          if (activeChatId === c.id) activeChatId = chats[0].id;
          saveJson(STORAGE_CHATS, chats);
          $("chat-search").addEventListener("input", () => {
    chatSearchQuery = $("chat-search").value;
    renderChatList();
  });

  function updateExtStatusUi() {
    const st = $("ext-status");
    if (extProvider?.url && extProvider?.model) {
      st.textContent = `Активен API: ${extProvider.model}`;
      $("model-badge").textContent = extProvider.model;
      $("model-badge").classList.add("accent");
      $("ext-url").value = extProvider.url;
      $("ext-model").value = extProvider.model;
      $("ext-key").value = extProvider.key || "";
    } else {
      st.textContent = "Используется локальный llama-server.exe";
    }
  }

  $("btn-ext-enable").onclick = () => {
    const url = $("ext-url").value.trim();
    const model = $("ext-model").value.trim();
    const key = $("ext-key").value.trim();
    if (!url || !model) return toast("Укажите Base URL и название модели");
    extProvider = { url, model, key };
    saveJson("astroai_desktop_ext_provider_v1", extProvider);
    updateExtStatusUi();
    toast("Внешний API подключён");
  };

  $("btn-ext-disable").onclick = () => {
    extProvider = null;
    localStorage.removeItem("astroai_desktop_ext_provider_v1");
    updateExtStatusUi();
    refreshLlmStatus();
    toast("Переключено на локальный llama-server.exe");
  };

  document.addEventListener("keydown", (e) => {
    if (e.ctrlKey && e.key.toLowerCase() === "n") {
      e.preventDefault();
      $("btn-new-chat").click();
    } else if (e.ctrlKey && e.key.toLowerCase() === "k") {
      e.preventDefault();
      $("prompt-input").focus();
    } else if (e.key === "Escape") {
      document.querySelectorAll(".modal").forEach((m) => m.classList.add("hidden"));
      $("at-popup").classList.add("hidden");
    }
  });

  renderChatList();
          renderMessages();
        };
        btn.appendChild(del);
      }
      list.appendChild(btn);
    });
  }

  let renderQueued = false;
  function scheduleRenderMessages() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => {
      renderQueued = false;
      renderMessages();
    });
  }

  let cachedWsFiles = [];

  function renderPlanBar(steps) {
    const el = $("plan-bar");
    if (!Array.isArray(steps) || !steps.length) {
      el.classList.add("hidden");
      el.innerHTML = "";
      return;
    }
    el.classList.remove("hidden");
    const statusMap = { done: "Выполнено", in_progress: "В работе", pending: "Ожидает" };
    el.innerHTML = steps
      .map((s) => `<div class="plan-item ${esc(s.status || "pending")}"><span>${esc(s.title || "")}</span><span>${esc(statusMap[s.status] || "Ожидает")}</span></div>`)
      .join("");
  }

  async function refreshWorkspaceDrawer() {
    if (!workspacePath) {
      $("drawer-files").innerHTML = '<div class="muted small">Сначала выберите рабочую папку.</div>';
      $("drawer-git").innerHTML = '<div class="muted small">Сначала выберите рабочую папку.</div>';
      return;
    }
    try {
      const files = await invoke("agent_list_files", { root: workspacePath, subdir: "", maxEntries: 150 });
      cachedWsFiles = files.filter((x) => !x.is_dir).map((x) => x.path);
      const box = $("drawer-files");
      box.innerHTML = "";
      files.forEach((f) => {
        const btn = document.createElement("button");
        btn.className = "ws-file-row";
        btn.innerHTML = `<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(f.is_dir ? "[dir] " + f.path : f.path)}</span>`;
        if (!f.is_dir) {
          btn.onclick = async () => {
            const pbox = $("file-preview-box");
            pbox.classList.remove("hidden");
            pbox.textContent = "Чтение " + f.path + "...";
            try {
              const content = await invoke("agent_read_file", {
                root: workspacePath,
                relPath: f.path,
                startLine: 1,
                endLine: 160,
              });
              pbox.textContent = content || "Файл пуст";
            } catch (err) {
              pbox.textContent = "Ошибка чтения: " + (err?.message || String(err));
            }
          };
          const ins = document.createElement("span");
          ins.className = "chat-del";
          ins.textContent = "@";
          ins.title = "Вставить в запрос";
          ins.onclick = (e) => {
            e.stopPropagation();
            const inp = $("prompt-input");
            inp.value = `${inp.value}${inp.value && !inp.value.endsWith(" ") ? " " : ""}@${f.path} `;
            inp.focus();
          };
          btn.appendChild(ins);
        }
        box.appendChild(btn);
      });
    } catch {}

    try {
      const st = await invoke("agent_git_status", { root: workspacePath });
      const gbox = $("drawer-git");
      gbox.innerHTML = "";
      const lines = st.split("\n").map((l) => l.trim()).filter(Boolean);
      if (!lines.length) {
        gbox.innerHTML = '<div class="muted small">Изменений нет или это не Git-репозиторий.</div>';
      } else {
        lines.forEach((ln) => {
          const code = ln.slice(0, 2).trim();
          const rel = ln.slice(2).trim();
          const row = document.createElement("div");
          row.className = "ws-file-row";
          row.innerHTML = `<span style="color:var(--accent);flex-shrink:0">${esc(code)}</span><span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(rel)}</span>`;
          row.onclick = async () => {
            try {
              const diff = await invoke("agent_git_diff", { root: workspacePath, relPath: rel });
              const oldLines = diff.split("\n").filter((x) => x.startsWith("-") && !x.startsWith("---")).map((x) => x.slice(1)).join("\n");
              const newLines = diff.split("\n").filter((x) => x.startsWith("+") && !x.startsWith("+++")).map((x) => x.slice(1)).join("\n");
              const preview = $("git-diff-preview");
              if (preview) {
                preview.innerHTML = "";
                preview.appendChild(diff.trim() ? buildDiffElement(oldLines, newLines) : Object.assign(document.createElement("div"), { className: "muted small", textContent: "Diff пуст" }));
              }
            } catch {}
          };
          const rev = document.createElement("span");
          rev.className = "chat-del";
          rev.textContent = "Откат";
          rev.onclick = async (e) => {
            e.stopPropagation();
            try {
              await invoke("agent_git_restore", { root: workspacePath, relPath: rel });
              toast("Восстановлен " + rel);
              refreshWorkspaceDrawer();
            } catch (err) {
              toast("Ошибка: " + (err?.message || String(err)));
            }
          };
          row.appendChild(rev);
          gbox.appendChild(row);
        });
      }
    } catch {}
  }

  function renderMessages() {
    const chat = activeChat();
    $("chat-title").textContent = chat.title;
    const box = $("messages");
    box.innerHTML = "";
    if (!chat.messages.length) {
      box.innerHTML = `<div style="margin:auto;text-align:center;color:#A1A1AA">
        <img src="astro_logo.png" style="width:52px;height:52px;border-radius:50%;margin-bottom:10px" />
        <div style="font-size:18px;font-weight:600;color:#F4F0F5;margin-bottom:6px">astroai Desktop</div>
        <div style="font-size:13px">Выберите GGUF-модель в разделе «Модели» или откройте «Шахматы»</div>
      </div>`;
      return;
    }
    chat.messages.forEach((m) => {
      const row = document.createElement("div");
      row.className = "msg-row " + (m.isUser ? "user" : "ai");
      if (m.isUser) {
        const b = document.createElement("div");
        b.className = "user-bubble";
        b.textContent = m.text;
        row.appendChild(b);
      } else {
        const b = document.createElement("div");
        b.className = "ai-bubble";
        b.innerHTML = renderAiHtml(m.text);
        row.appendChild(b);
        if (Array.isArray(m.toolSteps) && m.toolSteps.length) {
          m.toolSteps.forEach((ts) => {
            const c = appendToolStepCard(row, ts.name, ts.summary);
            c.setResult(ts.status, ts.cls, ts.output);
          });
        }
        const acts = document.createElement("div");
        acts.className = "msg-actions";
        if (m.tps) {
          const meta = document.createElement("span");
          meta.className = "msg-meta";
          meta.textContent = `${m.tps} т/с`;
          acts.appendChild(meta);
        }
        const copyBtn = document.createElement("button");
        copyBtn.className = "msg-action-btn";
        copyBtn.textContent = "Копировать";
        copyBtn.onclick = async () => {
          await navigator.clipboard.writeText(m.text || "");
          toast("Ответ скопирован");
        };
        acts.appendChild(copyBtn);
        const shareOneBtn = document.createElement("button");
        shareOneBtn.className = "msg-action-btn";
        shareOneBtn.textContent = "Поделиться";
        shareOneBtn.onclick = async () => {
          try {
            const idx = chat.messages.indexOf(m);
            const prevU = idx > 0 ? chat.messages[idx - 1] : null;
            const pair = prevU && prevU.isUser ? [prevU, m] : [m];
            const plain = JSON.stringify({
              title: chat.title,
              modelName: activeModelName() || "astroai",
              messages: pair.map((x) => ({ isUser: !!x.isUser, text: x.text || "", toolSteps: x.toolSteps })),
            });
            const { cipherB64, keyB64Url } = await encryptSharePayload(plain);
            const res = await invoke("share_payload", { jsonStr: JSON.stringify({ v: 2, cipher: cipherB64 }) });
            const obj = JSON.parse(res);
            await navigator.clipboard.writeText(`${obj.url}#${keyB64Url}`);
            toast("E2EE ссылка на ответ скопирована");
          } catch (e) {
            toast("Ошибка: " + (e?.message || String(e)));
          }
        };
        acts.appendChild(shareOneBtn);
        if (m === chat.messages[chat.messages.length - 1] && !isGenerating) {
          const regen = document.createElement("button");
          regen.className = "msg-action-btn";
          regen.textContent = "Регенерировать";
          regen.onclick = () => {
            const prevUser = [...chat.messages].slice(0, -1).reverse().find((x) => x.isUser);
            if (!prevUser) return;
            chat.messages.pop();
            $("prompt-input").value = prevUser.text;
            chat.messages.pop();
            saveJson(STORAGE_CHATS, chats);
            sendPrompt();
          };
          acts.appendChild(regen);
        }
        row.appendChild(acts);
      }
      box.appendChild(row);
    });
    box.scrollTop = box.scrollHeight;
  }

  async function encryptSharePayload(plainJson) {
    const keyBytes = crypto.getRandomValues(new Uint8Array(32));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cryptoKey = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["encrypt"]);
    const enc = new TextEncoder().encode(plainJson);
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, cryptoKey, enc));
    const combined = new Uint8Array(iv.length + ct.length);
    combined.set(iv, 0);
    combined.set(ct, iv.length);
    let bin = "";
    for (let i = 0; i < combined.length; i++) bin += String.fromCharCode(combined[i]);
    const cipherB64 = btoa(bin);
    let kbin = "";
    for (let i = 0; i < keyBytes.length; i++) kbin += String.fromCharCode(keyBytes[i]);
    const keyB64Url = btoa(kbin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    return { cipherB64, keyB64Url };
  }

  async function decryptSharePayload(cipherB64, keyB64Url) {
    const pad = (s) => s + "=".repeat((4 - (s.length % 4)) % 4);
    const keyRaw = atob(pad(keyB64Url.replace(/-/g, "+").replace(/_/g, "/")));
    const keyBytes = Uint8Array.from(keyRaw, (c) => c.charCodeAt(0));
    const combRaw = atob(cipherB64);
    const combined = Uint8Array.from(combRaw, (c) => c.charCodeAt(0));
    const iv = combined.slice(0, 12);
    const ct = combined.slice(12);
    const cryptoKey = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["decrypt"]);
    const plainBuf = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, cryptoKey, ct);
    return new TextDecoder().decode(plainBuf);
  }

  function setMode(mode) {
    currentMode = mode === "agent" ? "agent" : "chat";
    document.querySelectorAll("#mode-switch .mode-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.mode === currentMode);
    });
    $("workspace-bar").classList.toggle("hidden", currentMode !== "agent");
    $("workspace-path").textContent = workspacePath || "Не выбрана";
    $("prompt-input").placeholder = currentMode === "agent"
      ? "Опишите задачу для агента..."
      : "Спросите astroai...";
  }

  function buildDiffElement(oldText, newText) {
    const box = document.createElement("div");
    box.className = "diff-box";
    const oldLines = String(oldText || "").split("\n").slice(0, 40);
    const newLines = String(newText || "").split("\n").slice(0, 40);
    oldLines.forEach((ln) => {
      if (oldText !== "") {
        const d = document.createElement("div");
        d.className = "diff-line del";
        d.textContent = "- " + ln;
        box.appendChild(d);
      }
    });
    newLines.forEach((ln) => {
      const d = document.createElement("div");
      d.className = "diff-line add";
      d.textContent = "+ " + ln;
      box.appendChild(d);
    });
    return box;
  }

  function appendToolStepCard(container, name, argSummary) {
    const card = document.createElement("div");
    card.className = "tool-card";
    const head = document.createElement("div");
    head.className = "tool-head";
    head.innerHTML = `<span class="tool-name">${esc(name)}</span><span class="tool-arg">${esc(argSummary)}</span><span class="tool-status">Выполняется</span>`;
    head.onclick = () => card.classList.toggle("open");
    const body = document.createElement("div");
    body.className = "tool-body";
    card.append(head, body);
    container.appendChild(card);
    $("messages").scrollTop = $("messages").scrollHeight;
    return {
      setResult(statusText, cls, output, onRevert) {
        const st = head.querySelector(".tool-status");
        st.textContent = statusText;
        st.className = "tool-status " + (cls || "");
        body.textContent = output || "";
        if (onRevert) {
          const btn = document.createElement("button");
          btn.className = "tool-revert";
          btn.textContent = "Откатить изменение";
          btn.onclick = async () => {
            btn.disabled = true;
            btn.textContent = "Откат...";
            try {
              await onRevert();
              st.textContent = "Откачено";
              btn.remove();
            } catch (e) {
              btn.disabled = false;
              btn.textContent = "Откатить изменение";
              toast("Ошибка отката: " + (e?.message || String(e)));
            }
          };
          body.appendChild(document.createElement("br"));
          body.appendChild(btn);
        }
      },
    };
  }

  function askToolPermission(name, detailText, diffEl) {
    if (allowAllWriteInSession) return Promise.resolve(true);
    return new Promise((resolve) => {
      const box = $("messages");
      const card = document.createElement("div");
      card.className = "msg-row";
      const inner = document.createElement("div");
      inner.className = "perm-card";
      inner.innerHTML = `<div class="perm-title">Подтверждение действия: ${esc(name)}</div>`;
      if (diffEl) {
        const pathLine = document.createElement("div");
        pathLine.className = "muted small";
        pathLine.textContent = detailText;
        inner.append(pathLine, diffEl);
      } else {
        const det = document.createElement("div");
        det.className = "perm-detail";
        det.textContent = detailText;
        inner.appendChild(det);
      }
      const actions = document.createElement("div");
      actions.className = "perm-actions";
      const bAllow = document.createElement("button");
      bAllow.className = "btn-primary";
      bAllow.textContent = "Разрешить";
      const bAll = document.createElement("button");
      bAll.className = "icon-btn";
      bAll.textContent = "Всегда в сессии";
      const bDeny = document.createElement("button");
      bDeny.className = "icon-btn";
      bDeny.textContent = "Отклонить";
      const finish = (ok, rememberAll = false) => {
        if (rememberAll) allowAllWriteInSession = true;
        card.remove();
        resolve(ok);
      };
      bAllow.onclick = () => finish(true);
      bAll.onclick = () => finish(true, true);
      bDeny.onclick = () => finish(false);
      actions.append(bAllow, bAll, bDeny);
      inner.appendChild(actions);
      card.appendChild(inner);
      box.appendChild(card);
      box.scrollTop = box.scrollHeight;
    });
  }

  async function executeAgentTool(name, args, aiMsg) {
    const needsPerm = name === "write_file" || name === "edit_file" || name === "run_command";
    const summary = args.path || args.command || args.query || args.subdir || "";
    const stepUi = appendToolStepCard($("messages"), name, summary);
    let backupContent = null;
    if (needsPerm) {
      let diffEl = null;
      let detail = args.command || args.path || "";
      if (name === "edit_file") {
        diffEl = buildDiffElement(args.target || "", args.replacement || "");
      } else if (name === "write_file") {
        diffEl = buildDiffElement("", args.content || "");
      }
      const ok = await askToolPermission(name, detail, diffEl);
      if (!ok) {
        stepUi.setResult("Отклонено", "error", "Пользователь отклонил действие");
        if (aiMsg) {
          aiMsg.toolSteps = aiMsg.toolSteps || [];
          aiMsg.toolSteps.push({ name, summary, status: "Отклонено", cls: "error", output: "Пользователь отклонил действие" });
        }
        return "Действие отклонено пользователем.";
      }
      if (name === "edit_file" || name === "write_file") {
        try {
          const rawBackup = await invoke("agent_read_file", {
            root: workspacePath,
            relPath: args.path || "",
            startLine: 1,
            endLine: 5000,
          });
          backupContent = rawBackup
            .replace(/\n\.\.\. показано до строки.*$/m, "")
            .split("\n")
            .filter((l) => /^\d+: /.test(l))
            .map((l) => l.replace(/^\d+: /, ""))
            .join("\n");
          const cpKey = args.path || "";
          if (cpKey && !taskCheckpoint.has(cpKey)) {
            taskCheckpoint.set(cpKey, backupContent);
          }
        } catch {
          backupContent = null;
        }
      }
    }
    try {
      let resText = "";
      let revertFn = null;
      if (name === "update_plan") {
        renderPlanBar(args.steps || []);
        resText = "План обновлён";
      } else if (name === "list_files") {
        const items = await invoke("agent_list_files", { root: workspacePath, subdir: args.subdir || "" });
        resText = items.map((x) => `${x.is_dir ? "[dir] " : ""}${x.path}${x.is_dir ? "" : ` (${x.size} B)`}`).join("\n") || "Папка пуста";
      } else if (name === "read_file") {
        resText = await invoke("agent_read_file", {
          root: workspacePath,
          relPath: args.path || "",
          startLine: args.start_line ? Number(args.start_line) : null,
          endLine: args.end_line ? Number(args.end_line) : null,
        });
      } else if (name === "search_text") {
        const hits = await invoke("agent_search_text", { root: workspacePath, query: args.query || "" });
        resText = hits.map((h) => `${h.path}:${h.line}: ${h.text}`).join("\n") || "Совпадений не найдено";
      } else if (name === "write_file") {
        resText = await invoke("agent_write_file", { root: workspacePath, relPath: args.path || "", content: args.content ?? "" });
        if (backupContent !== null) {
          const saved = backupContent;
          const rel = args.path || "";
          revertFn = async () => {
            await invoke("agent_write_file", { root: workspacePath, relPath: rel, content: saved });
            toast(`Откачен файл ${rel}`);
          };
        }
      } else if (name === "edit_file") {
        resText = await invoke("agent_edit_file", {
          root: workspacePath,
          relPath: args.path || "",
          target: args.target ?? "",
          replacement: args.replacement ?? "",
        });
        const rel = args.path || "";
        const oldT = args.target ?? "";
        const newT = args.replacement ?? "";
        revertFn = async () => {
          await invoke("agent_edit_file", { root: workspacePath, relPath: rel, target: newT, replacement: oldT });
          toast(`Откачен файл ${rel}`);
        };
      } else if (name === "run_command") {
        const out = await invoke("agent_run_command", { root: workspacePath, command: args.command || "" });
        resText = `Exit code: ${out.exit_code}\n${out.stdout}${out.stderr ? `\nSTDERR:\n${out.stderr}` : ""}`.trim();
      } else {
        throw new Error(`Неизвестный инструмент: ${name}`);
      }
      stepUi.setResult("Готово", "done", resText, revertFn);
      if (aiMsg) {
        aiMsg.toolSteps = aiMsg.toolSteps || [];
        aiMsg.toolSteps.push({ name, summary, status: "Готово", cls: "done", output: resText.slice(0, 4000) });
        saveJson(STORAGE_CHATS, chats);
      }
      if (name === "edit_file" || name === "write_file") refreshWorkspaceDrawer();
      return resText;
    } catch (e) {
      const msg = e?.message || String(e);
      stepUi.setResult("Ошибка", "error", msg);
      if (aiMsg) {
        aiMsg.toolSteps = aiMsg.toolSteps || [];
        aiMsg.toolSteps.push({ name, summary, status: "Ошибка", cls: "error", output: msg });
        saveJson(STORAGE_CHATS, chats);
      }
      return `Ошибка инструмента ${name}: ${msg}`;
    }
  }

  function parseInlineToolCalls(text) {
    const calls = [];
    const re = /<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/gi;
    let m;
    while ((m = re.exec(text)) !== null) {
      try {
        const obj = JSON.parse(m[1]);
        if (obj && obj.name) calls.push({ name: obj.name, arguments: obj.arguments || obj.args || {} });
      } catch {}
    }
    return calls;
  }

  async function expandFileMentions(text) {
    const matches = [...text.matchAll(/@([a-zA-Z0-9_.\-/\\]+)/g)].slice(0, 4);
    if (!matches.length) return text;
    const extras = [];
    for (const m of matches) {
      const rel = m[1];
      try {
        const content = await invoke("agent_read_file", { root: workspacePath, relPath: rel, startLine: 1, endLine: 200 });
        extras.push(`Файл ${rel}:\n${content}`);
      } catch {}
    }
    return extras.length ? `${text}\n\n${extras.join("\n\n")}` : text;
  }

  function compactConversation(conv) {
    if (conv.length <= 6) return;
    for (let i = 1; i < conv.length - 4; i++) {
      const msg = conv[i];
      if ((msg.role === "tool" || msg.role === "user") && typeof msg.content === "string" && msg.content.length > 1600) {
        msg.content = msg.content.slice(0, 900) + "\n... вывод сокращён для экономии контекста";
      }
    }
  }

  function activeEndpoint() {
    return extProvider?.url ? extProvider.url.replace(/\/+$/, "") : llmEndpoint;
  }

  function activeAuthHeaders() {
    const h = { "Content-Type": "application/json" };
    if (extProvider?.key) h["Authorization"] = `Bearer ${extProvider.key}`;
    return h;
  }

  function activeModelName() {
    return extProvider?.model || runningModel;
  }

  async function sendAgentTask(chat, userText) {
    const aiMsg = { isUser: false, text: "" };
    chat.messages.push(aiMsg);
    saveJson(STORAGE_CHATS, chats);
    $("chat-search").addEventListener("input", () => {
    chatSearchQuery = $("chat-search").value;
    renderChatList();
  });

  function updateExtStatusUi() {
    const st = $("ext-status");
    if (extProvider?.url && extProvider?.model) {
      st.textContent = `Активен API: ${extProvider.model}`;
      $("model-badge").textContent = extProvider.model;
      $("model-badge").classList.add("accent");
      $("ext-url").value = extProvider.url;
      $("ext-model").value = extProvider.model;
      $("ext-key").value = extProvider.key || "";
    } else {
      st.textContent = "Используется локальный llama-server.exe";
    }
  }

  $("btn-ext-enable").onclick = () => {
    const url = $("ext-url").value.trim();
    const model = $("ext-model").value.trim();
    const key = $("ext-key").value.trim();
    if (!url || !model) return toast("Укажите Base URL и название модели");
    extProvider = { url, model, key };
    saveJson("astroai_desktop_ext_provider_v1", extProvider);
    updateExtStatusUi();
    toast("Внешний API подключён");
  };

  $("btn-ext-disable").onclick = () => {
    extProvider = null;
    localStorage.removeItem("astroai_desktop_ext_provider_v1");
    updateExtStatusUi();
    refreshLlmStatus();
    toast("Переключено на локальный llama-server.exe");
  };

  document.addEventListener("keydown", (e) => {
    if (e.ctrlKey && e.key.toLowerCase() === "n") {
      e.preventDefault();
      $("btn-new-chat").click();
    } else if (e.ctrlKey && e.key.toLowerCase() === "k") {
      e.preventDefault();
      $("prompt-input").focus();
    } else if (e.key === "Escape") {
      document.querySelectorAll(".modal").forEach((m) => m.classList.add("hidden"));
      $("at-popup").classList.add("hidden");
    }
  });

  renderChatList();
    renderMessages();

    let projectMap = "";
    try {
      const top = await invoke("agent_list_files", { root: workspacePath, subdir: "", maxEntries: 60 });
      if (top.length) {
        projectMap = "\n\nСтруктура рабочей папки:\n" + top.map((x) => `${x.is_dir ? "[dir] " : ""}${x.path}`).join("\n");
      }
    } catch {}

    const expandedUser = await expandFileMentions(userText);
    const historyMsgs = chat.messages.slice(0, -1).map((m, idx, arr) => ({
      role: m.isUser ? "user" : "assistant",
      content: m.isUser
        ? (idx === arr.length - 1 ? expandedUser : m.text)
        : m.text.replace(/<think>[\s\S]*?<\/think>/gi, "").replace(/<\|channel>thought[\s\S]*?<channel\|>/gi, "").trim(),
    }));

    let projectRules = "";
    for (const ruleFile of ["ASTRO.md", "AGENTS.md"]) {
      try {
        const rules = await invoke("agent_read_file", { root: workspacePath, relPath: ruleFile, startLine: 1, endLine: 200 });
        if (rules && rules.trim()) {
          projectRules = `\n\nПравила проекта (${ruleFile}):\n${rules.slice(0, 3000)}`;
          break;
        }
      } catch {}
    }
    taskCheckpoint = new Map();
    const presetText = PROMPT_PRESETS[settings.promptPreset || "default"] || "";
    const conversation = [
      { role: "system", content: AGENT_SYSTEM_PROMPT + (presetText ? `\n${presetText}` : "") + projectRules + projectMap },
      ...historyMsgs,
    ];

    for (let step = 0; step < 12; step++) {
      compactConversation(conversation);
      $("status-line").textContent = `Агент: шаг ${step + 1}/12`;
      const agentUrl = extProvider?.url ? `${activeEndpoint()}/chat/completions` : `${llmEndpoint}/v1/chat/completions`;
      const resp = await fetch(agentUrl, {
        method: "POST",
        headers: activeAuthHeaders(),
        signal: abortCtrl.signal,
        body: JSON.stringify({
          model: activeModelName() || undefined,
          messages: conversation,
          tools: AGENT_TOOLS,
          stream: true,
          temperature: Math.min(Number(settings.temp), 0.4),
          max_tokens: Number(settings.maxTokens),
        }),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);

      const reader = resp.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      let stepText = "";
      const baseText = aiMsg.text ? `${aiMsg.text}\n\n` : "";
      const tcMap = new Map();

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop();
        for (const ln of lines) {
          if (!ln.startsWith("data:")) continue;
          const payload = ln.slice(5).trim();
          if (payload === "[DONE]") break;
          try {
            const obj = JSON.parse(payload);
            const delta = obj.choices?.[0]?.delta || {};
            if (delta.content) {
              stepText += delta.content;
              const visible = stepText.replace(/<tool_call>[\s\S]*?(?:<\/tool_call>|$)/gi, "").trim();
              if (visible) {
                aiMsg.text = baseText + visible;
                scheduleRenderMessages();
              }
            }
            if (Array.isArray(delta.tool_calls)) {
              for (const dt of delta.tool_calls) {
                const idx = dt.index ?? 0;
                if (!tcMap.has(idx)) {
                  tcMap.set(idx, { id: dt.id || `call_${idx}`, type: "function", function: { name: "", arguments: "" } });
                }
                const entry = tcMap.get(idx);
                if (dt.id) entry.id = dt.id;
                if (dt.function?.name) entry.function.name += dt.function.name;
                if (dt.function?.arguments) entry.function.arguments += dt.function.arguments;
              }
            }
          } catch {}
        }
      }

      const nativeCalls = [...tcMap.values()].filter((x) => x.function.name);
      const parsedInline = nativeCalls.length ? [] : parseInlineToolCalls(stepText);
      const cleanText = stepText.replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, "").trim();
      if (cleanText) {
        aiMsg.text = baseText + cleanText;
        renderMessages();
      }

      if (!nativeCalls.length && !parsedInline.length) break;

      if (nativeCalls.length) {
        conversation.push({ role: "assistant", content: cleanText || null, tool_calls: nativeCalls });
        for (const tc of nativeCalls) {
          let args = {};
          try { args = JSON.parse(tc.function.arguments || "{}"); } catch {}
          const result = await executeAgentTool(tc.function.name, args, aiMsg);
          conversation.push({ role: "tool", tool_call_id: tc.id, content: result });
        }
      } else {
        conversation.push({ role: "assistant", content: stepText });
        const results = [];
        for (const tc of parsedInline) {
          const result = await executeAgentTool(tc.name, tc.arguments, aiMsg);
          results.push(`Результат ${tc.name}:\n${result}`);
        }
        conversation.push({ role: "user", content: results.join("\n\n") });
      }
    }
    saveJson(STORAGE_CHATS, chats);
    $("status-line").textContent = "";
    if (taskCheckpoint.size > 0) {
      const snap = new Map(taskCheckpoint);
      const cpCard = appendToolStepCard($("messages"), "checkpoint", `${snap.size} изм. файл(ов)`);
      cpCard.setResult("Сохранён", "done", [...snap.keys()].join("\n"), async () => {
        for (const [rel, oldContent] of snap.entries()) {
          await invoke("agent_write_file", { root: workspacePath, relPath: rel, content: oldContent });
        }
        refreshWorkspaceDrawer();
        toast(`Откачено файлов: ${snap.size}`);
      });
    }
  }

  function expandSlashCommand(text) {
    const t = text.trim();
    if (t === "/clear") {
      $("btn-new-chat").click();
      return null;
    }
    if (t.startsWith("/plan")) return "Составь план через update_plan и выполни: " + t.slice(5).trim();
    if (t.startsWith("/fix")) return "Найди причину ошибки, исправь её через edit_file и проверь сборку/тесты: " + t.slice(4).trim();
    if (t.startsWith("/review")) return "Проведи код-ревью текущей рабочей папки, укажи конкретные баги и улучшения: " + t.slice(7).trim();
    if (t.startsWith("/test")) return "Запусти тесты/сборку через run_command и сообщи результат: " + t.slice(5).trim();
    return text;
  }

  async function sendPrompt() {
    if (isGenerating) {
      abortCtrl?.abort();
      return;
    }
    const input = $("prompt-input");
    const rawText = input.value.trim();
    if (!rawText) return;
    const text = expandSlashCommand(rawText);
    if (text === null) {
      input.value = "";
      return;
    }
    if (!activeModelName()) {
      toast("Сначала запустите локальную GGUF-модель или подключите API в «Модели»");
      openModelsModal();
      return;
    }
    if (currentMode === "agent" && !workspacePath) {
      toast("Сначала выберите рабочую папку проекта");
      return;
    }

    input.value = "";
    const chat = activeChat();
    if (!chat.messages.length) chat.title = rawText.slice(0, 42);
    chat.mode = currentMode;
    chat.workspace = workspacePath || chat.workspace || "";
    const attachedBlock = pendingAttachments.length
      ? "\n\n" + pendingAttachments.map((a) => `Файл ${a.name}:\n${a.content}`).join("\n\n")
      : "";
    const displayText = pendingAttachments.length
      ? `${text}\n[Файлы: ${pendingAttachments.map((a) => a.name).join(", ")}]`
      : text;
    pendingAttachments = [];
    renderAttachments();
    chat.messages.push({ isUser: true, text: displayText + (currentMode === "agent" ? attachedBlock : "") });
    isGenerating = true;
    $("btn-send").textContent = "Стоп";
    abortCtrl = new AbortController();

    if (currentMode === "agent") {
      try {
        await sendAgentTask(chat, text);
      } catch (e) {
        if (e.name !== "AbortError") toast("Ошибка агента: " + (e?.message || String(e)));
        $("status-line").textContent = "";
      } finally {
        isGenerating = false;
        $("btn-send").textContent = "Отправить";
      }
      return;
    }

    const aiMsg = { isUser: false, text: "" };
    chat.messages.push(aiMsg);
    saveJson(STORAGE_CHATS, chats);
    $("chat-search").addEventListener("input", () => {
    chatSearchQuery = $("chat-search").value;
    renderChatList();
  });

  function updateExtStatusUi() {
    const st = $("ext-status");
    if (extProvider?.url && extProvider?.model) {
      st.textContent = `Активен API: ${extProvider.model}`;
      $("model-badge").textContent = extProvider.model;
      $("model-badge").classList.add("accent");
      $("ext-url").value = extProvider.url;
      $("ext-model").value = extProvider.model;
      $("ext-key").value = extProvider.key || "";
    } else {
      st.textContent = "Используется локальный llama-server.exe";
    }
  }

  $("btn-ext-enable").onclick = () => {
    const url = $("ext-url").value.trim();
    const model = $("ext-model").value.trim();
    const key = $("ext-key").value.trim();
    if (!url || !model) return toast("Укажите Base URL и название модели");
    extProvider = { url, model, key };
    saveJson("astroai_desktop_ext_provider_v1", extProvider);
    updateExtStatusUi();
    toast("Внешний API подключён");
  };

  $("btn-ext-disable").onclick = () => {
    extProvider = null;
    localStorage.removeItem("astroai_desktop_ext_provider_v1");
    updateExtStatusUi();
    refreshLlmStatus();
    toast("Переключено на локальный llama-server.exe");
  };

  document.addEventListener("keydown", (e) => {
    if (e.ctrlKey && e.key.toLowerCase() === "n") {
      e.preventDefault();
      $("btn-new-chat").click();
    } else if (e.ctrlKey && e.key.toLowerCase() === "k") {
      e.preventDefault();
      $("prompt-input").focus();
    } else if (e.key === "Escape") {
      document.querySelectorAll(".modal").forEach((m) => m.classList.add("hidden"));
      $("at-popup").classList.add("hidden");
    }
  });

  renderChatList();
    renderMessages();
    $("status-line").textContent = "Генерация...";

    try {
      const apiMsgs = chat.messages.slice(0, -1).map((m) => ({
        role: m.isUser ? "user" : "assistant",
        content: m.isUser ? m.text : m.text.replace(/<think>[\s\S]*?<\/think>/gi, "").replace(/<\|channel>thought[\s\S]*?<channel\|>/gi, "").trim(),
      }));
      const tStart = performance.now();
      let genChunks = 0;
      const chatUrl = extProvider?.url ? `${activeEndpoint()}/chat/completions` : `${llmEndpoint}/v1/chat/completions`;
      const resp = await fetch(chatUrl, {
        method: "POST",
        headers: activeAuthHeaders(),
        signal: abortCtrl.signal,
        body: JSON.stringify({
          model: activeModelName() || undefined,
          messages: apiMsgs,
          stream: true,
          temperature: Number(settings.temp),
          max_tokens: Number(settings.maxTokens),
        }),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const reader = resp.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop();
        for (const ln of lines) {
          if (!ln.startsWith("data:")) continue;
          const payload = ln.slice(5).trim();
          if (payload === "[DONE]") break;
          try {
            const obj = JSON.parse(payload);
            const delta = obj.choices?.[0]?.delta?.content || "";
            if (delta) {
              aiMsg.text += delta;
              genChunks++;
              const sec = Math.max(0.05, (performance.now() - tStart) / 1000);
              const tpsNow = (genChunks / sec).toFixed(1);
              aiMsg.tps = tpsNow;
              $("status-line").textContent = `${tpsNow} т/с`;
              scheduleRenderMessages();
            }
          } catch {}
        }
      }
      saveJson(STORAGE_CHATS, chats);
      $("status-line").textContent = "";
    } catch (e) {
      if (e.name !== "AbortError") {
        aiMsg.text = `Ошибка генерации: ${(e?.message || String(e))}`;
        renderMessages();
      }
      $("status-line").textContent = "";
    } finally {
      isGenerating = false;
      $("btn-send").textContent = "Отправить";
    }
  }

  async function shareChat() {
    const chat = activeChat();
    if (!chat.messages.length) return toast("Чат пуст");
    try {
      const plain = JSON.stringify({
        title: chat.title,
        modelName: activeModelName() || "astroai",
        workspace: workspacePath ? workspacePath.split(/[\\/]/).pop() : "",
        messages: chat.messages
          .filter((m) => m.text.trim() || (Array.isArray(m.toolSteps) && m.toolSteps.length))
          .map((m) => ({
            isUser: !!m.isUser,
            text: m.text || "",
            toolSteps: Array.isArray(m.toolSteps) ? m.toolSteps.slice(0, 30) : undefined,
          })),
      });
      const { cipherB64, keyB64Url } = await encryptSharePayload(plain);
      const res = await invoke("share_payload", {
        jsonStr: JSON.stringify({ v: 2, cipher: cipherB64 }),
      });
      const obj = JSON.parse(res);
      const url = `${obj.url}#${keyB64Url}`;
      await navigator.clipboard.writeText(url);
      toast("Зашифрованная E2EE ссылка скопирована");
    } catch (e) {
      toast("Ошибка шаринга: " + (e?.message || String(e)));
    }
  }

  // ---- Models Modal ----
  async function refreshLlmStatus() {
    try {
      const st = await invoke("llm_status");
      llmEndpoint = st.endpoint;
      runningModel = st.running ? st.model : null;
      $("llm-engine-status").textContent = st.installed
        ? (st.running ? `Запущена: ${st.model}` : "llama-server.exe установлен")
        : "llama-server.exe не установлен";
      $("btn-install-llm").textContent = st.installed ? "Обновить движок" : "Установить движок";
      $("model-badge").textContent = runningModel || "Модель не запущена";
      $("model-badge").classList.toggle("accent", !!runningModel);
    } catch {}
  }

  async function openModelsModal() {
    $("modal-models").classList.remove("hidden");
    await refreshLlmStatus();
    await loadLocalModels();
    await loadRemoteModels();
  }

  async function loadLocalModels() {
    const box = $("local-models-list");
    try {
      const files = await invoke("list_local_models");
      if (!files.length) {
        box.innerHTML = '<div class="muted small">Локальных GGUF пока нет — скачайте из каталога ниже.</div>';
        return;
      }
      box.innerHTML = "";
      files.forEach((f) => {
        const row = document.createElement("div");
        row.className = "model-row";
        const isRun = runningModel === f;
        row.innerHTML = `<span style="font-size:13px">${esc(f)}</span>`;
        const acts = document.createElement("div");
        acts.style.display = "flex";
        acts.style.gap = "6px";
        const runBtn = document.createElement("button");
        runBtn.className = isRun ? "icon-btn" : "btn-primary";
        runBtn.textContent = isRun ? "Стоп" : "Запустить";
        runBtn.onclick = async () => {
          if (isRun) {
            await invoke("llm_stop");
          } else {
            toast("Запуск модели...");
            await invoke("llm_start", {
              modelFilename: f,
              ctxSize: Number(settings.ctx),
              threads: Number(settings.threads),
              gpuLayers: Number(settings.gpuLayers ?? 0),
            });
          }
          await refreshLlmStatus();
          await loadLocalModels();
        };
        const delBtn = document.createElement("button");
        delBtn.className = "icon-btn";
        delBtn.textContent = "Удалить";
        delBtn.onclick = async () => {
          await invoke("delete_model", { filename: f });
          await loadLocalModels();
        };
        acts.append(runBtn, delBtn);
        row.appendChild(acts);
        box.appendChild(row);
      });
    } catch (e) {
      box.innerHTML = `<div class="muted small">${esc((e?.message || String(e)))}</div>`;
    }
  }

  async function loadRemoteModels() {
    const box = $("remote-models-list");
    box.innerHTML = '<div class="muted small">Загрузка каталога...</div>';
    try {
      const txt = await invoke("fetch_remote_models");
      const data = JSON.parse(txt);
      const list = Array.isArray(data) ? data : (data.models || []);
      box.innerHTML = "";
      list.forEach((m) => {
        const row = document.createElement("div");
        row.className = "model-row";
        const fname = (m.url || "").split("/").pop().split("?")[0] || `${m.id}.gguf`;
        row.innerHTML = `<div><div class="bold" style="font-size:13px">${esc(m.name || m.id)}</div><div class="muted small">${esc(m.sizeLabel || "")} • ${esc(m.quant || "")}</div></div>`;
        const dlBtn = document.createElement("button");
        dlBtn.className = "icon-btn";
        dlBtn.textContent = "Скачать";
        dlBtn.onclick = async () => {
          dlBtn.disabled = true;
          dlBtn.textContent = "0%";
          try {
            await invoke("download_model", { id: m.id, url: m.url, filename: fname });
            toast("Скачано: " + fname);
            dlBtn.textContent = "Готово";
            await loadLocalModels();
          } catch (e) {
            toast("Ошибка загрузки: " + (e?.message || String(e)));
            dlBtn.disabled = false;
            dlBtn.textContent = "Скачать";
          }
        };
        dlBtn.dataset.dlId = m.id;
        row.appendChild(dlBtn);
        box.appendChild(row);
      });
    } catch (e) {
      box.innerHTML = `<div class="muted small">Не удалось загрузить каталог: ${esc((e?.message || String(e)))}</div>`;
    }
  }

  // ---- CHESS ----
  let chessInited = false;
  async function initChessView() {
    renderBoard();
    if (chessInited) return;
    chessInited = true;
    await updateNnueWeights(false);
  }

  async function updateNnueWeights(force) {
    $("chess-engine-badge").textContent = "Загрузка NNUE v9 с HF...";
    try {
      const st = await invoke("ensure_nnue_weights", { force });
      $("chess-engine-badge").textContent =
        st.source === "huggingface"
          ? "Astro Gambit 1 • HF NNUE v9 (393 KB)"
          : "Astro Gambit 1 • NNUE v9 (393 KB)";
      if (force) toast(st.source === "huggingface" ? "NNUE v9 обновлён с HuggingFace" : "Используется встроенная копия");
    } catch {
      $("chess-engine-badge").textContent = "Astro Gambit 1 • NNUE v9";
    }
  }

  function formatEval(cp) {
    if (Math.abs(cp) > 29000) {
      const mn = Math.max(1, Math.ceil((30000 - Math.abs(cp)) / 2));
      return cp > 0 ? `+M${mn}` : `-M${mn}`;
    }
    return (cp >= 0 ? "+" : "") + (cp / 100).toFixed(1);
  }

  function updateEvalUi(cp) {
    lastEvalWhiteCp = cp;
    $("chess-eval-label").textContent = formatEval(cp);
    const share = Math.max(5, Math.min(95, ((Math.tanh(cp / 400) + 1) / 2) * 100));
    $("eval-fill").style.width = `${share}%`;
  }

  function boardString64() {
    let s = "";
    for (let sq = 0; sq < 64; sq++) {
      const p = board.sq[sq];
      s += p < 12 ? PCHAR[p] : ".";
    }
    return s;
  }

  function getStatusLabel() {
    const legal = board.legalMoves();
    const chk = board.inCheck(board.side);
    if (!legal.length) {
      if (chk) return board.side === 0 ? "Мат • Победа чёрных" : "Мат • Победа белых";
      return "Пат • Ничья";
    }
    if (board.halfmove >= 100) return "Ничья (50 ходов)";
    if (chk) return board.side === 0 ? "Шах! Ход белых" : "Шах! Ход чёрных";
    return board.side === 0 ? "Ход белых" : "Ход чёрных";
  }

  function getStatusCode() {
    const legal = board.legalMoves();
    const chk = board.inCheck(board.side);
    if (!legal.length) return chk ? (board.side === 0 ? "checkmate_black" : "checkmate_white") : "stalemate";
    if (board.halfmove >= 100) return "draw_50";
    if (chk) return "check";
    return "playing";
  }

  function renderBoard() {
    const el = $("chess-board");
    el.innerHTML = "";
    const last = moveHistory.length ? moveHistory[moveHistory.length - 1] : "";
    const sqIdx = (s) => (s && s.length >= 2 ? (s.charCodeAt(1) - 49) * 8 + (s.charCodeAt(0) - 97) : -1);
    const lf = last.length >= 4 ? sqIdx(last.slice(0, 2)) : -1;
    const lt = last.length >= 4 ? sqIdx(last.slice(2, 4)) : -1;
    const hf = hintUci.length >= 4 ? sqIdx(hintUci.slice(0, 2)) : -1;
    const ht = hintUci.length >= 4 ? sqIdx(hintUci.slice(2, 4)) : -1;
    const chkSq = board.inCheck(board.side) ? board.kSq[board.side] : -1;

    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 8; c++) {
        const rank = flipped ? r : 7 - r;
        const file = flipped ? 7 - c : c;
        const sq = rank * 8 + file;
        const p = board.sq[sq];
        const div = document.createElement("div");
        div.className = "sq " + (((rank + file) % 2 === 1) ? "l" : "d");
        if (sq === lf || sq === lt) div.classList.add("last");
        if (sq === hf || sq === ht) div.classList.add("hint");
        if (sq === selectedSq) div.classList.add("sel");
        if (sq === chkSq) div.classList.add("chk");
        div.onclick = () => onSquareClick(sq);

        if (c === 0) {
          const rk = document.createElement("span");
          rk.className = "coord rk";
          rk.textContent = String(rank + 1);
          div.appendChild(rk);
        }
        if (r === 7) {
          const fl = document.createElement("span");
          fl.className = "coord fl";
          fl.textContent = String.fromCharCode(97 + file);
          div.appendChild(fl);
        }
        if (p < 12) {
          const ch = PCHAR[p];
          const sp = document.createElement("span");
          sp.className = "pc " + (p < 6 ? "w" : "b");
          sp.textContent = GLYPH[ch.toLowerCase()];
          div.appendChild(sp);
        }
        if (legalTargets.has(sq)) {
          const m = document.createElement("div");
          m.className = p < 12 ? "ring" : "dot";
          div.appendChild(m);
        }
        el.appendChild(div);
      }
    }

    $("chess-turn-label").textContent = chessThinking ? "Astro Gambit думает..." : getStatusLabel();
    const mvEl = $("chess-moves");
    if (!moveHistory.length) {
      mvEl.textContent = "Ходов пока нет";
    } else {
      const pairs = [];
      for (let i = 0; i < moveHistory.length; i += 2) {
        pairs.push(`<span><span class="muted">${i / 2 + 1}.</span> ${moveHistory[i]}${moveHistory[i + 1] ? " " + moveHistory[i + 1] : ""}</span>`);
      }
      mvEl.innerHTML = pairs.join("");
      mvEl.scrollTop = mvEl.scrollHeight;
    }
  }

  function sqToVisualRC(sq) {
    const rank = sq >> 3;
    const file = sq & 7;
    const r = flipped ? rank : 7 - rank;
    const c = flipped ? 7 - file : file;
    return [r, c];
  }

  function animateBoardMove(fromSq, toSq, pieceIdx, capturedIdx) {
    const el = $("chess-board");
    if (!el || fromSq < 0 || toSq < 0 || pieceIdx >= 12) return;
    const [fr, fc] = sqToVisualRC(fromSq);
    const [tr, tc] = sqToVisualRC(toSq);

    if (capturedIdx >= 0 && capturedIdx < 12) {
      const burst = document.createElement("div");
      burst.className = "capture-burst";
      burst.style.left = `${tc * 12.5}%`;
      burst.style.top = `${tr * 12.5}%`;
      el.appendChild(burst);

      const ghost = document.createElement("div");
      ghost.className = "capture-ghost " + (capturedIdx < 6 ? "w" : "b");
      ghost.textContent = GLYPH[PCHAR[capturedIdx].toLowerCase()];
      ghost.style.left = `${tc * 12.5}%`;
      ghost.style.top = `${tr * 12.5}%`;
      el.appendChild(ghost);
      setTimeout(() => { burst.remove(); ghost.remove(); }, 340);
    }

    const mover = document.createElement("div");
    mover.className = "anim-piece " + (pieceIdx < 6 ? "w" : "b");
    mover.textContent = GLYPH[PCHAR[pieceIdx].toLowerCase()];
    mover.style.left = `${fc * 12.5}%`;
    mover.style.top = `${fr * 12.5}%`;
    mover.style.transform = "translate(0%, 0%) scale(1.12)";
    el.appendChild(mover);

    const dx = (tc - fc) * 100;
    const dy = (tr - fr) * 100;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        mover.style.transform = `translate(${dx}%, ${dy}%) scale(1)`;
      });
    });
    setTimeout(() => mover.remove(), 230);
  }

  function applyUciMove(uci, withAnim = false) {
    const legal = board.legalMoves();
    const m = legal.find((x) => AstroEngine.mUci(x) === uci);
    if (!m) return false;
    const fromSq = AstroEngine.mFrom(m);
    const toSq = AstroEngine.mTo(m);
    const movingPiece = board.sq[fromSq];
    const capturedPiece = board.sq[toSq] < 12 ? board.sq[toSq] : -1;
    board.makeMove(m);
    moveHistory.push(uci);
    if (withAnim) {
      setTimeout(() => animateBoardMove(fromSq, toSq, movingPiece, capturedPiece), 0);
    }
    return true;
  }

  function onSquareClick(sq) {
    if (chessThinking) return;
    const isPlayerTurn = (playerIsWhite && board.side === 0) || (!playerIsWhite && board.side === 1);
    if (!isPlayerTurn || !board.legalMoves().length) return;

    if (selectedSq !== -1 && legalTargets.has(sq)) {
      const matching = legalFromSel.filter((m) => AstroEngine.mTo(m) === sq);
      if (matching.length > 1) {
        pendingPromo = matching;
        $("modal-promo").classList.remove("hidden");
      } else if (matching.length === 1) {
        makePlayerMove(AstroEngine.mUci(matching[0]));
      }
      return;
    }
    const p = board.sq[sq];
    const isOwn = p < 12 && (playerIsWhite ? p < 6 : p >= 6);
    if (isOwn) {
      selectedSq = sq;
      legalFromSel = board.legalMoves().filter((m) => AstroEngine.mFrom(m) === sq);
      legalTargets = new Set(legalFromSel.map((m) => AstroEngine.mTo(m)));
    } else {
      selectedSq = -1;
      legalFromSel = [];
      legalTargets = new Set();
    }
    renderBoard();
  }

  function makePlayerMove(uci) {
    if (!applyUciMove(uci, true)) return;
    selectedSq = -1;
    legalFromSel = [];
    legalTargets = new Set();
    hintUci = "";
    renderBoard();
    triggerEngineMove();
  }

  async function triggerEngineMove() {
    const engineTurn = (playerIsWhite && board.side === 1) || (!playerIsWhite && board.side === 0);
    if (!engineTurn || !board.legalMoves().length) return;
    chessThinking = true;
    renderBoard();
    try {
      const res = await invoke("chess_best_move", {
        moves: moveHistory,
        maxDepth: diffDepth,
        movetimeMs: diffMs,
        sideToMove: board.side === 0 ? "w" : "b",
      });
      if (res?.bestmove) {
        applyUciMove(res.bestmove, true);
        updateEvalUi(res.score_white_cp || 0);
        const knps = Math.round((res.nps || 0) / 1000);
        $("chess-telemetry").textContent = `d${res.depth} • ${res.nodes} узлов • ${knps}k nps • ход ${res.bestmove}`;
      }
    } catch {
      const r = AstroEngine.search(board.fen(), Math.min(diffDepth, 4), Math.min(diffMs, 400), 100);
      if (r?.uci) {
        applyUciMove(r.uci);
        updateEvalUi(r.scoreWhite || 0);
      }
    } finally {
      chessThinking = false;
      renderBoard();
    }
  }

  function resetChess(asWhite = playerIsWhite) {
    if (chessThinking) return;
    playerIsWhite = asWhite;
    flipped = !asWhite;
    board = new AstroEngine.Board(AstroEngine.START_FEN);
    moveHistory = [];
    selectedSq = -1;
    legalFromSel = [];
    legalTargets = new Set();
    hintUci = "";
    $("chess-telemetry").textContent = "";
    updateEvalUi(0);
    document.querySelectorAll("[data-side]").forEach((b) => {
      b.classList.toggle("active", (b.dataset.side === "w") === playerIsWhite);
    });
    renderBoard();
    triggerEngineMove();
  }

  function undoChess() {
    if (chessThinking || !moveHistory.length) return;
    const isPlayerTurn = (playerIsWhite && board.side === 0) || (!playerIsWhite && board.side === 1);
    moveHistory.pop();
    if (isPlayerTurn && moveHistory.length) moveHistory.pop();
    board = new AstroEngine.Board(AstroEngine.START_FEN);
    const replay = [...moveHistory];
    moveHistory = [];
    replay.forEach((u) => applyUciMove(u));
    selectedSq = -1;
    legalTargets = new Set();
    hintUci = "";
    renderBoard();
  }

  async function requestHint() {
    if (chessThinking || !board.legalMoves().length) return;
    chessThinking = true;
    renderBoard();
    try {
      const res = await invoke("chess_best_move", {
        moves: moveHistory,
        maxDepth: 8,
        movetimeMs: 450,
        sideToMove: board.side === 0 ? "w" : "b",
      });
      hintUci = res?.bestmove || "";
      if (hintUci) {
        updateEvalUi(res.score_white_cp || 0);
        toast("Подсказка: " + hintUci);
      }
    } catch {}
    chessThinking = false;
    renderBoard();
  }

  async function shareChessGame() {
    try {
      const diffActive = document.querySelector("#diff-chips .chip.active")?.textContent || "Клубный";
      const res = await invoke("share_payload", {
        jsonStr: JSON.stringify({
          type: "chess",
          title: "Партия • Astro Gambit 1",
          board: boardString64(),
          side: board.side === 0 ? "w" : "b",
          status: getStatusCode(),
          evalCp: lastEvalWhiteCp,
          playerIsWhite,
          difficulty: diffActive,
          moves: moveHistory,
        }),
      });
      const obj = JSON.parse(res);
      await navigator.clipboard.writeText(obj.url);
      toast("Ссылка на партию скопирована!");
    } catch (e) {
      toast("Ошибка шаринга: " + (e?.message || String(e)));
    }
  }

  // ---- Wire DOM ----
  $("btn-new-chat").onclick = () => {
    const nc = newChatObj();
    chats.unshift(nc);
    activeChatId = nc.id;
    saveJson(STORAGE_CHATS, chats);
    $("chat-search").addEventListener("input", () => {
    chatSearchQuery = $("chat-search").value;
    renderChatList();
  });

  function updateExtStatusUi() {
    const st = $("ext-status");
    if (extProvider?.url && extProvider?.model) {
      st.textContent = `Активен API: ${extProvider.model}`;
      $("model-badge").textContent = extProvider.model;
      $("model-badge").classList.add("accent");
      $("ext-url").value = extProvider.url;
      $("ext-model").value = extProvider.model;
      $("ext-key").value = extProvider.key || "";
    } else {
      st.textContent = "Используется локальный llama-server.exe";
    }
  }

  $("btn-ext-enable").onclick = () => {
    const url = $("ext-url").value.trim();
    const model = $("ext-model").value.trim();
    const key = $("ext-key").value.trim();
    if (!url || !model) return toast("Укажите Base URL и название модели");
    extProvider = { url, model, key };
    saveJson("astroai_desktop_ext_provider_v1", extProvider);
    updateExtStatusUi();
    toast("Внешний API подключён");
  };

  $("btn-ext-disable").onclick = () => {
    extProvider = null;
    localStorage.removeItem("astroai_desktop_ext_provider_v1");
    updateExtStatusUi();
    refreshLlmStatus();
    toast("Переключено на локальный llama-server.exe");
  };

  document.addEventListener("keydown", (e) => {
    if (e.ctrlKey && e.key.toLowerCase() === "n") {
      e.preventDefault();
      $("btn-new-chat").click();
    } else if (e.ctrlKey && e.key.toLowerCase() === "k") {
      e.preventDefault();
      $("prompt-input").focus();
    } else if (e.key === "Escape") {
      document.querySelectorAll(".modal").forEach((m) => m.classList.add("hidden"));
      $("at-popup").classList.add("hidden");
    }
  });

  renderChatList();
    renderMessages();
    showView("chat");
  };
  $("btn-open-chess").onclick = () => showView("chess");
  $("btn-topbar-chess").onclick = () => showView("chess");
  $("btn-chess-back").onclick = () => showView("chat");
  $("btn-models").onclick = openModelsModal;
  $("btn-refresh-catalog").onclick = loadRemoteModels;
  $("btn-share-chat").onclick = shareChat;

  $("btn-install-llm").onclick = async () => {
    $("btn-install-llm").disabled = true;
    try {
      await invoke("llm_install", { backend: settings.backend || "vulkan" });
      toast("llama-server.exe установлен");
      await refreshLlmStatus();
    } catch (e) {
      toast("Ошибка установки: " + (e?.message || String(e)));
    } finally {
      $("btn-install-llm").disabled = false;
    }
  };

  document.querySelectorAll("#backend-chips .chip").forEach((b) => {
    b.classList.toggle("active", b.dataset.backend === (settings.backend || "vulkan"));
    b.onclick = () => {
      document.querySelectorAll("#backend-chips .chip").forEach((x) => x.classList.remove("active"));
      b.classList.add("active");
      settings.backend = b.dataset.backend;
      saveJson(STORAGE_SETTINGS, settings);
    };
  });

  $("btn-settings").onclick = () => {
    $("set-temp").value = settings.temp;
    $("set-max-tokens").value = settings.maxTokens;
    $("set-ctx").value = settings.ctx;
    $("set-threads").value = settings.threads;
    $("set-gpu-layers").value = settings.gpuLayers ?? 20;
    $("set-thinking").checked = settings.thinking;
    $("modal-settings").classList.remove("hidden");
  };
  $("btn-save-settings").onclick = () => {
    settings = {
      temp: Number($("set-temp").value) || 0.7,
      maxTokens: Number($("set-max-tokens").value) || 1024,
      ctx: Number($("set-ctx").value) || 8192,
      threads: Number($("set-threads").value) || 4,
      gpuLayers: Math.max(0, Number($("set-gpu-layers").value) || 0),
      backend: settings.backend || "vulkan",
      thinking: $("set-thinking").checked,
    };
    saveJson(STORAGE_SETTINGS, settings);
    $("modal-settings").classList.add("hidden");
    toast("Настройки сохранены");
  };

  document.querySelectorAll("[data-close]").forEach((b) => {
    b.onclick = () => $(b.dataset.close).classList.add("hidden");
  });

  $("btn-send").onclick = sendPrompt;
  $("prompt-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendPrompt();
    }
  });

  // Chess buttons
  $("btn-chess-new").onclick = () => resetChess(playerIsWhite);
  $("btn-chess-undo").onclick = undoChess;
  $("btn-chess-hint").onclick = requestHint;
  $("btn-chess-flip").onclick = () => { flipped = !flipped; renderBoard(); };
  $("btn-chess-share").onclick = shareChessGame;
  $("btn-chess-hf").onclick = () => updateNnueWeights(true);

  document.querySelectorAll("[data-side]").forEach((b) => {
    b.onclick = () => resetChess(b.dataset.side === "w");
  });
  document.querySelectorAll("#diff-chips .chip").forEach((b) => {
    b.onclick = () => {
      document.querySelectorAll("#diff-chips .chip").forEach((x) => x.classList.remove("active"));
      b.classList.add("active");
      diffDepth = Number(b.dataset.depth);
      diffMs = Number(b.dataset.ms);
    };
  });
  document.querySelectorAll("[data-promo]").forEach((b) => {
    b.onclick = () => {
      const pChar = b.dataset.promo;
      const list = pendingPromo || [];
      pendingPromo = null;
      $("modal-promo").classList.add("hidden");
      const m = list.find((x) => AstroEngine.mUci(x).endsWith(pChar)) || list[0];
      if (m) makePlayerMove(AstroEngine.mUci(m));
    };
  });

  // Tauri progress events
  listen("model-progress", (ev) => {
    const p = ev.payload;
    const btn = document.querySelector(`[data-dl-id="${p.id}"]`);
    if (btn) btn.textContent = `${Math.round(p.progress * 100)}%`;
  });
  listen("llm-install-progress", (ev) => {
    $("llm-install-log").textContent = String(ev.payload || "");
  });

  async function checkUpdates() {
    try {
      const info = await invoke("check_desktop_update");
      if (!info || !info.available) return;
      $("update-title").textContent = `Доступно обновление ${info.version}`;
      $("update-notes").textContent = info.notes || "Новая версия astroai Desktop готова к установке.";
      $("btn-do-update").onclick = async () => {
        $("btn-do-update").disabled = true;
        $("btn-do-update").textContent = "Загрузка...";
        try {
          await invoke("install_desktop_update", {
            downloadUrl: info.download_url,
            assetName: info.asset_name,
          });
        } catch (e) {
          toast("Ошибка обновления: " + (e?.message || String(e)));
          $("btn-do-update").disabled = false;
          $("btn-do-update").textContent = "Обновить";
        }
      };
      $("modal-update").classList.remove("hidden");
    } catch {}
  }

  async function handlePendingShare() {
    try {
      const url = await invoke("take_pending_share");
      if (!url) return;
      const m = url.match(/astroai:\/\/share\/([a-zA-Z0-9_-]{6,64})(?:#([a-zA-Z0-9_-]+))?/);
      if (!m) return;
      const raw = await invoke("fetch_shared_item", { shareId: m[1] });
      let data = JSON.parse(raw);
      if (data.v === 2 && data.cipher) {
        if (!m[2]) return toast("Отсутствует ключ расшифровки E2EE");
        const plain = await decryptSharePayload(data.cipher, m[2]);
        data = JSON.parse(plain);
      }
      if (data.type === "chess" && Array.isArray(data.moves)) {
        showView("chess");
        playerIsWhite = data.playerIsWhite !== false;
        flipped = !playerIsWhite;
        board = new AstroEngine.Board(AstroEngine.START_FEN);
        moveHistory = [];
        data.moves.forEach((u) => applyUciMove(u));
        updateEvalUi(data.evalCp || 0);
        document.querySelectorAll("[data-side]").forEach((b) => {
          b.classList.toggle("active", (b.dataset.side === "w") === playerIsWhite);
        });
        renderBoard();
        toast("Партия загружена");
      } else if (Array.isArray(data.messages)) {
        const imported = {
          id: crypto.randomUUID(),
          title: data.title || "Общий чат",
          messages: data.messages.map((x) => ({ isUser: !!x.isUser, text: x.text || "" })),
        };
        chats.unshift(imported);
        activeChatId = imported.id;
        saveJson(STORAGE_CHATS, chats);
        $("chat-search").addEventListener("input", () => {
    chatSearchQuery = $("chat-search").value;
    renderChatList();
  });

  function updateExtStatusUi() {
    const st = $("ext-status");
    if (extProvider?.url && extProvider?.model) {
      st.textContent = `Активен API: ${extProvider.model}`;
      $("model-badge").textContent = extProvider.model;
      $("model-badge").classList.add("accent");
      $("ext-url").value = extProvider.url;
      $("ext-model").value = extProvider.model;
      $("ext-key").value = extProvider.key || "";
    } else {
      st.textContent = "Используется локальный llama-server.exe";
    }
  }

  $("btn-ext-enable").onclick = () => {
    const url = $("ext-url").value.trim();
    const model = $("ext-model").value.trim();
    const key = $("ext-key").value.trim();
    if (!url || !model) return toast("Укажите Base URL и название модели");
    extProvider = { url, model, key };
    saveJson("astroai_desktop_ext_provider_v1", extProvider);
    updateExtStatusUi();
    toast("Внешний API подключён");
  };

  $("btn-ext-disable").onclick = () => {
    extProvider = null;
    localStorage.removeItem("astroai_desktop_ext_provider_v1");
    updateExtStatusUi();
    refreshLlmStatus();
    toast("Переключено на локальный llama-server.exe");
  };

  document.addEventListener("keydown", (e) => {
    if (e.ctrlKey && e.key.toLowerCase() === "n") {
      e.preventDefault();
      $("btn-new-chat").click();
    } else if (e.ctrlKey && e.key.toLowerCase() === "k") {
      e.preventDefault();
      $("prompt-input").focus();
    } else if (e.key === "Escape") {
      document.querySelectorAll(".modal").forEach((m) => m.classList.add("hidden"));
      $("at-popup").classList.add("hidden");
    }
  });

  renderChatList();
        renderMessages();
        showView("chat");
        toast("Чат загружен");
      } else if (data.v === 2) {
        toast("Этот чат зашифрован E2EE — откройте его в браузере или на Android");
      }
    } catch (e) {
      toast("Не удалось открыть ссылку: " + (e?.message || String(e)));
    }
  }

  document.querySelectorAll("#mode-switch .mode-btn").forEach((b) => {
    b.onclick = () => setMode(b.dataset.mode);
  });
  $("btn-pick-workspace").onclick = async () => {
    try {
      const dir = await invoke("pick_workspace_dir");
      if (dir) {
        workspacePath = dir;
        allowAllWriteInSession = false;
        localStorage.setItem(STORAGE_WORKSPACE, dir);
        $("workspace-path").textContent = dir;
        toast("Рабочая папка выбрана");
      }
    } catch (e) {
      toast("Ошибка выбора папки: " + (e?.message || String(e)));
    }
  };

  async function refreshLlmLogs() {
    try {
      const txt = await invoke("llm_get_logs");
      $("llm-logs-box").textContent = txt.trim() || "Нет записей";
    } catch {}
  }

  $("btn-toggle-drawer").onclick = () => {
    const d = $("ws-drawer");
    d.classList.toggle("hidden");
    if (!d.classList.contains("hidden")) refreshWorkspaceDrawer();
  };
  $("btn-refresh-drawer").onclick = refreshWorkspaceDrawer;
  document.querySelectorAll(".drawer-tab").forEach((b) => {
    b.onclick = () => {
      document.querySelectorAll(".drawer-tab").forEach((x) => x.classList.remove("active"));
      b.classList.add("active");
      $("drawer-files").classList.toggle("hidden", b.dataset.dtab !== "files");
      $("drawer-git").classList.toggle("hidden", b.dataset.dtab !== "git");
    };
  });

  $("prompt-input").addEventListener("input", () => {
    const val = $("prompt-input").value;
    const popup = $("at-popup");
    const m = val.match(/@([a-zA-Z0-9_.\-/\\]*)$/);
    if (currentMode !== "agent" || !m || !cachedWsFiles.length) {
      popup.classList.add("hidden");
      return;
    }
    const q = m[1].toLowerCase();
    const hits = cachedWsFiles.filter((f) => f.toLowerCase().includes(q)).slice(0, 8);
    if (!hits.length) {
      popup.classList.add("hidden");
      return;
    }
    popup.innerHTML = "";
    hits.forEach((f) => {
      const it = document.createElement("button");
      it.className = "at-item";
      it.textContent = f;
      it.onclick = () => {
        $("prompt-input").value = val.replace(/@([a-zA-Z0-9_.\-/\\]*)$/, `@${f} `);
        popup.classList.add("hidden");
        $("prompt-input").focus();
      };
      popup.appendChild(it);
    });
    popup.classList.remove("hidden");
  });

  $("btn-refresh-logs").onclick = refreshLlmLogs;
  $("btn-dl-custom-gguf").onclick = async () => {
    const url = $("custom-gguf-url").value.trim();
    if (!url || !url.startsWith("https://")) return toast("Укажите корректную HTTPS ссылку на GGUF");
    const fname = url.split("/").pop().split("?")[0] || "custom-model.gguf";
    const btn = $("btn-dl-custom-gguf");
    btn.disabled = true;
    btn.textContent = "Загрузка...";
    try {
      await invoke("download_model", { id: "custom", url, filename: fname.endsWith(".gguf") ? fname : `${fname}.gguf` });
      toast("Скачано: " + fname);
      $("custom-gguf-url").value = "";
      await loadLocalModels();
    } catch (e) {
      toast("Ошибка загрузки: " + (e?.message || String(e)));
    } finally {
      btn.disabled = false;
      btn.textContent = "Скачать";
    }
  };

  $("chat-search").addEventListener("input", () => {
    chatSearchQuery = $("chat-search").value;
    renderChatList();
  });

  function updateExtStatusUi() {
    const st = $("ext-status");
    if (extProvider?.url && extProvider?.model) {
      st.textContent = `Активен API: ${extProvider.model}`;
      $("model-badge").textContent = extProvider.model;
      $("model-badge").classList.add("accent");
      $("ext-url").value = extProvider.url;
      $("ext-model").value = extProvider.model;
      $("ext-key").value = extProvider.key || "";
    } else {
      st.textContent = "Используется локальный llama-server.exe";
    }
  }

  $("btn-ext-enable").onclick = () => {
    const url = $("ext-url").value.trim();
    const model = $("ext-model").value.trim();
    const key = $("ext-key").value.trim();
    if (!url || !model) return toast("Укажите Base URL и название модели");
    extProvider = { url, model, key };
    saveJson("astroai_desktop_ext_provider_v1", extProvider);
    updateExtStatusUi();
    toast("Внешний API подключён");
  };

  $("btn-ext-disable").onclick = () => {
    extProvider = null;
    localStorage.removeItem("astroai_desktop_ext_provider_v1");
    updateExtStatusUi();
    refreshLlmStatus();
    toast("Переключено на локальный llama-server.exe");
  };

  document.addEventListener("keydown", (e) => {
    if (e.ctrlKey && e.key.toLowerCase() === "n") {
      e.preventDefault();
      $("btn-new-chat").click();
    } else if (e.ctrlKey && e.key.toLowerCase() === "k") {
      e.preventDefault();
      $("prompt-input").focus();
    } else if (e.key === "Escape") {
      document.querySelectorAll(".modal").forEach((m) => m.classList.add("hidden"));
      $("at-popup").classList.add("hidden");
    }
  });

  function renderAttachments() {
    const box = $("drop-attachments");
    if (!pendingAttachments.length) {
      box.classList.add("hidden");
      box.innerHTML = "";
      return;
    }
    box.classList.remove("hidden");
    box.innerHTML = "";
    pendingAttachments.forEach((att, idx) => {
      const chip = document.createElement("div");
      chip.className = "attach-item";
      const sp = document.createElement("span");
      sp.textContent = att.name;
      const rm = document.createElement("button");
      rm.textContent = "Убрать";
      rm.onclick = () => {
        pendingAttachments.splice(idx, 1);
        renderAttachments();
      };
      chip.append(sp, rm);
      box.appendChild(chip);
    });
  }

  const composerEl = document.querySelector(".composer");
  composerEl.addEventListener("dragover", (e) => {
    e.preventDefault();
    composerEl.classList.add("drag-over");
  });
  composerEl.addEventListener("dragleave", () => composerEl.classList.remove("drag-over"));
  composerEl.addEventListener("drop", async (e) => {
    e.preventDefault();
    composerEl.classList.remove("drag-over");
    const files = [...(e.dataTransfer?.files || [])].slice(0, 5);
    for (const f of files) {
      if (f.size > 512 * 1024) {
        toast(`Файл ${f.name} больше 512 КБ`);
        continue;
      }
      try {
        const content = await f.text();
        pendingAttachments.push({ name: f.name, content: content.slice(0, 12000) });
      } catch {
        toast(`Не удалось прочитать ${f.name}`);
      }
    }
    renderAttachments();
  });

  $("btn-export-chat").onclick = () => {
    const chat = activeChat();
    if (!chat.messages.length) return toast("Чат пуст");
    const md = [
      `# ${chat.title}`,
      "",
      ...chat.messages.map((m) => `## ${m.isUser ? "Пользователь" : "astroai"}\n\n${m.text || ""}\n`),
    ].join("\n");
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${(chat.title || "astroai-chat").replace(/[^\wа-яА-Я-]+/g, "_")}.md`;
    a.click();
    URL.revokeObjectURL(a.href);
    toast("Экспортировано в Markdown");
  };

  document.querySelectorAll("#provider-presets .chip").forEach((b) => {
    b.onclick = () => {
      $("ext-url").value = b.dataset.purl;
      $("ext-model").value = b.dataset.pmodel;
      toast("Подставлен шаблон " + b.textContent);
    };
  });

  document.querySelectorAll("#prompt-presets .chip").forEach((b) => {
    b.classList.toggle("active", b.dataset.ppreset === (settings.promptPreset || "default"));
    b.onclick = () => {
      document.querySelectorAll("#prompt-presets .chip").forEach((x) => x.classList.remove("active"));
      b.classList.add("active");
      settings.promptPreset = b.dataset.ppreset;
      saveJson(STORAGE_SETTINGS, settings);
    };
  });

  async function openModelDropdown() {
    const dd = $("model-dropdown");
    if (!dd.classList.contains("hidden")) {
      dd.classList.add("hidden");
      return;
    }
    dd.innerHTML = "";
    try {
      const files = await invoke("list_local_models");
      files.forEach((f) => {
        const item = document.createElement("button");
        item.className = "md-item" + (runningModel === f && !extProvider ? " active" : "");
        item.innerHTML = `<span>${esc(f.replace(/\.gguf$/i, ""))}</span><span class="md-item-sub">${runningModel === f && !extProvider ? "Активна • локальный GGUF" : "Локальный GGUF"}</span>`;
        item.onclick = async () => {
          dd.classList.add("hidden");
          extProvider = null;
          localStorage.removeItem("astroai_desktop_ext_provider_v1");
          toast("Запуск " + f + "...");
          try {
            await invoke("llm_start", {
              modelFilename: f,
              ctxSize: Number(settings.ctx),
              threads: Number(settings.threads),
              gpuLayers: Number(settings.gpuLayers ?? 0),
            });
            await refreshLlmStatus();
            toast("Запущена: " + f);
          } catch (e) {
            toast("Ошибка запуска: " + (e?.message || String(e)));
          }
        };
        dd.appendChild(item);
      });
    } catch {}
    if (extProvider?.model) {
      const apiItem = document.createElement("button");
      apiItem.className = "md-item active";
      apiItem.innerHTML = `<span>${esc(extProvider.model)}</span><span class="md-item-sub">Внешний API</span>`;
      apiItem.onclick = () => dd.classList.add("hidden");
      dd.appendChild(apiItem);
    }
    const manageBtn = document.createElement("button");
    manageBtn.className = "md-item";
    manageBtn.innerHTML = `<span style="color:var(--accent)">Управление моделями и квантованиями</span>`;
    manageBtn.onclick = () => {
      dd.classList.add("hidden");
      openModelsModal();
    };
    dd.appendChild(manageBtn);
    dd.classList.remove("hidden");
  }

  $("btn-model-dropdown").onclick = (e) => {
    e.stopPropagation();
    openModelDropdown();
  };

  $("btn-attach-menu").onclick = (e) => {
    e.stopPropagation();
    $("attach-menu").classList.toggle("hidden");
  };

  document.querySelectorAll("#attach-menu button").forEach((b) => {
    b.onclick = () => {
      $("attach-menu").classList.add("hidden");
      const inp = $("file-attach-input");
      inp.accept = b.dataset.accept || "*/*";
      inp.value = "";
      inp.click();
    };
  });

  $("file-attach-input").addEventListener("change", async (e) => {
    const files = [...(e.target.files || [])].slice(0, 6);
    for (const f of files) {
      const isText = f.type.startsWith("text/") || /\.(md|js|ts|py|rs|kt|java|cpp|c|h|json|xml|html|css|log|csv|txt)$/i.test(f.name);
      if (isText && f.size <= 512 * 1024) {
        try {
          const content = await f.text();
          pendingAttachments.push({ name: f.name, content: content.slice(0, 12000) });
        } catch {
          toast(`Не удалось прочитать ${f.name}`);
        }
      } else {
        pendingAttachments.push({
          name: f.name,
          content: `[Прикреплённый файл: ${f.name}, размер ${(f.size / 1024).toFixed(1)} КБ, тип ${f.type || "binary"}]`,
        });
      }
    }
    renderAttachments();
  });

  $("btn-list-hf-quants").onclick = async () => {
    const repo = $("custom-gguf-url").value.trim();
    const box = $("hf-quants-list");
    if (!repo) return toast("Введите репозиторий (например Qwen/Qwen2.5-Coder-0.5B-Instruct-GGUF)");
    box.innerHTML = '<div class="muted small">Поиск квантований на Hugging Face...</div>';
    try {
      const list = await invoke("list_hf_gguf_files", { repoOrUrl: repo });
      if (!list.length) {
        box.innerHTML = '<div class="muted small">Файлы .gguf не найдены в корне репозитория</div>';
        return;
      }
      box.innerHTML = "";
      list.forEach((f) => {
        const row = document.createElement("div");
        row.className = "model-row";
        row.innerHTML = `<span style="font-size:12.5px;overflow:hidden;text-overflow:ellipsis">${esc(f.filename)}</span>`;
        const b = document.createElement("button");
        b.className = "icon-btn accent";
        b.textContent = "Скачать";
        b.dataset.dlId = f.filename;
        b.onclick = async () => {
          b.disabled = true;
          b.textContent = "Загрузка...";
          try {
            await invoke("download_model", { id: f.filename, url: f.url, filename: f.filename });
            b.textContent = "Готово";
            toast("Скачано: " + f.filename);
            await loadLocalModels();
          } catch (err) {
            b.disabled = false;
            b.textContent = "Скачать";
            toast("Ошибка: " + (err?.message || String(err)));
          }
        };
        row.appendChild(b);
        box.appendChild(row);
      });
    } catch (e) {
      box.innerHTML = `<div class="muted small">Ошибка: ${esc(e?.message || String(e))}</div>`;
    }
  };

  document.addEventListener("click", () => {
    $("model-dropdown").classList.add("hidden");
    $("attach-menu").classList.add("hidden");
  });

  renderChatList();
  renderMessages();
  refreshLlmStatus();
  updateExtStatusUi();
  handlePendingShare();
  checkUpdates();
})();
