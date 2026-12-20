(() => {
  "use strict";

  const invoke = (cmd, args = {}) =>
    window.__TAURI__?.core?.invoke ? window.__TAURI__.core.invoke(cmd, args) : Promise.reject(new Error("Tauri API unavailable"));
  const listen = (evt, cb) =>
    window.__TAURI__?.event?.listen ? window.__TAURI__.event.listen(evt, cb) : Promise.resolve(() => {});

  const STORAGE_CHATS = "astroai_desktop_chats_v1";
  const STORAGE_SETTINGS = "astroai_desktop_settings_v1";

  let chats = loadJson(STORAGE_CHATS, []);
  if (!chats.length) chats = [newChatObj()];
  let activeChatId = chats[0].id;
  let settings = Object.assign(
    { temp: 0.7, maxTokens: 1024, ctx: 8192, threads: 4, gpuLayers: 20, backend: "vulkan", thinking: true },
    loadJson(STORAGE_SETTINGS, {})
  );
  let llmEndpoint = "http://127.0.0.1:18432";
  let runningModel = null;
  let isGenerating = false;
  let abortCtrl = null;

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
        parts.push(`<div class="code-card"><div class="code-head"><span>${esc(lang)}</span><span style="cursor:pointer" onclick="navigator.clipboard.writeText(this.closest('.code-card').querySelector('pre').innerText)">Копировать</span></div><pre>${esc(code)}</pre></div>`);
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
    chats.forEach((c) => {
      const btn = document.createElement("button");
      btn.className = "chat-item" + (c.id === activeChatId ? " active" : "");
      btn.innerHTML = `<span class="chat-item-title">${esc(c.title)}</span>`;
      btn.onclick = () => { activeChatId = c.id; renderChatList(); renderMessages(); showView("chat"); };
      if (chats.length > 1) {
        const del = document.createElement("span");
        del.className = "chat-del";
        del.textContent = "Удалить";
        del.onclick = (e) => {
          e.stopPropagation();
          chats = chats.filter((x) => x.id !== c.id);
          if (activeChatId === c.id) activeChatId = chats[0].id;
          saveJson(STORAGE_CHATS, chats);
          renderChatList();
          renderMessages();
        };
        btn.appendChild(del);
      }
      list.appendChild(btn);
    });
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
      }
      box.appendChild(row);
    });
    box.scrollTop = box.scrollHeight;
  }

  async function sendPrompt() {
    if (isGenerating) {
      abortCtrl?.abort();
      return;
    }
    const input = $("prompt-input");
    const text = input.value.trim();
    if (!text) return;
    if (!runningModel) {
      toast("Сначала установите и запустите GGUF-модель в «Модели»");
      openModelsModal();
      return;
    }

    input.value = "";
    const chat = activeChat();
    if (!chat.messages.length) chat.title = text.slice(0, 42);
    chat.messages.push({ isUser: true, text });
    const aiMsg = { isUser: false, text: "" };
    chat.messages.push(aiMsg);
    saveJson(STORAGE_CHATS, chats);
    renderChatList();
    renderMessages();

    isGenerating = true;
    $("btn-send").textContent = "Стоп";
    $("status-line").textContent = "Генерация...";
    abortCtrl = new AbortController();

    try {
      const apiMsgs = chat.messages.slice(0, -1).map((m) => ({
        role: m.isUser ? "user" : "assistant",
        content: m.isUser ? m.text : m.text.replace(/<think>[\s\S]*?<\/think>/gi, "").replace(/<\|channel>thought[\s\S]*?<channel\|>/gi, "").trim(),
      }));
      const resp = await fetch(`${llmEndpoint}/v1/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: abortCtrl.signal,
        body: JSON.stringify({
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
              renderMessages();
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
      const res = await invoke("share_payload", {
        jsonStr: JSON.stringify({
          title: chat.title,
          modelName: runningModel || "astroai",
          messages: chat.messages.filter((m) => m.text.trim()),
        }),
      });
      const obj = JSON.parse(res);
      await navigator.clipboard.writeText(obj.url);
      toast("Ссылка скопирована: " + obj.url);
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

  function applyUciMove(uci) {
    const legal = board.legalMoves();
    const m = legal.find((x) => AstroEngine.mUci(x) === uci);
    if (!m) return false;
    board.makeMove(m);
    moveHistory.push(uci);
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
    if (!applyUciMove(uci)) return;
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
        applyUciMove(res.bestmove);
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
      const m = url.match(/astroai:\/\/share\/([a-zA-Z0-9_-]{6,64})/);
      if (!m) return;
      const raw = await invoke("fetch_shared_item", { shareId: m[1] });
      const data = JSON.parse(raw);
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

  renderChatList();
  renderMessages();
  refreshLlmStatus();
  handlePendingShare();
  checkUpdates();
})();
