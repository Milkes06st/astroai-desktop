<p align="center">
  <img src="src/astro_logo.png" alt="astroai Desktop" width="104" />
</p>

<h1 align="center">astroai Desktop</h1>

<p align="center">
  <strong>Лёгкий локальный ИИ и нативный шахматный движок Astro Gambit 1 для Windows.<br/>
  Быстрый, приватный, работает офлайн прямо на вашем ПК.</strong>
</p>

<p align="center">
  <a href="https://github.com/Milkes06st/astroai-desktop/releases/latest">
    <img src="https://img.shields.io/badge/Windows-x64%20%7C%204.7%20MB-EBBF44?style=for-the-badge&logo=windows&logoColor=0A0A0B&labelColor=1A1A1F" alt="Windows Download" />
  </a>
  <a href="https://github.com/Milkes06st/astroai-desktop/releases/latest">
    <img src="https://img.shields.io/badge/Tauri-v2-EBBF44?style=for-the-badge&logo=tauri&logoColor=EBBF44&labelColor=1A1A1F" alt="Tauri v2" />
  </a>
  <a href="https://huggingface.co/Milkes0/astro-gambit-1">
    <img src="https://img.shields.io/badge/Astro%20Gambit%201-NNUE%20v9-EBBF44?style=for-the-badge&labelColor=1A1A1F" alt="Astro Gambit 1" />
  </a>
  <a href="LICENSE">
    <img src="https://img.shields.io/badge/License-All%20Rights%20Reserved-EF4444?style=for-the-badge&labelColor=1A1A1F" alt="License" />
  </a>
</p>

<p align="center">
  <a href="https://github.com/Milkes06st/astroai-desktop/releases/latest/download/astroai_1.1.3_x64-setup.exe"><strong>Скачать .exe (4.8 МБ)</strong></a> ·
  <a href="https://github.com/Milkes06st/astroai-desktop/releases/latest/download/astroai_1.1.3_x64_en-US.msi">Скачать .msi (6.4 МБ)</a> ·
  <a href="https://astro.zetro.sbs">Официальный сайт</a> ·
  <a href="https://github.com/Milkes06st/astroai">Версия для Android</a>
</p>

---

## ✨ Возможности

### 💬 Локальный ИИ-чат (`llama.cpp`)
- **Установка движка в 1 клик:** `llama-server.exe` скачивается и распаковывается прямо внутри приложения (без ручной настройки PATH и окружения).
- **Единый каталог моделей:** автоматическая загрузка списка GGUF-моделей с `astro.zetro.sbs/api/models.json`, прогресс-бар скачивания и локальное управление файлами.
- **Стриминг ответов (SSE):** плавная генерация с возможностью остановки в любой момент.
- **Тонкая настройка:** температура, `max_tokens`, размер контекста (до `32 768`), количество потоков CPU, переключатель блока мыслей.
- **Умное форматирование:** Markdown, заголовки, код с кнопкой копирования, формулы LaTeX (`$...$`, `$$...$$`) и сворачиваемые блоки размышлений для **`<think>...</think>`** и **Gemma 4 (`<|channel>thought...<channel|>`)**.

### ♞ Нативные шахматы — Astro Gambit 1
- **C++20 битбордный движок (`astro_gambit_nnue.exe`)** — скомпилирован статически, запускается без внешних DLL и даёт высокую скорость поиска на CPU.
- **Нейросеть `NNUE v9` (`393 КБ`):** автоматически подтягивается с Hugging Face ([`Milkes0/astro-gambit-1`](https://huggingface.co/Milkes0/astro-gambit-1)) с офлайн-фолбеком на встроенные веса.
- **Полный набор функций:** 5 уровней сложности (`Новичок` → `Гросс`), выбор стороны (белые/чёрные), переворот доски, живая шкала оценки, телеметрия движка (`depth`, `nodes`, `nps`), подсказка хода, отмена хода, превращение пешки и история партии.

### Встроенная агентская оболочка (Agent Harness)
- Режимы **Чат** и **Агент** с выбором рабочей папки и боковой панелью **Файлы и Git** (`git status`, `git diff`, откат в 1 клик).
- 7 инструментов в Rust: `list_files`, `read_file`, `search_text`, `write_file`, `edit_file`, `run_command`, `update_plan`.
- SSE-стриминг, inline diff перед правками, откат изменений, автоподсказка `@файл`, слэш-команды (`/plan`, `/fix`, `/review`, `/test`, `/clear`), сохранение `toolSteps`, горячие клавиши (`Ctrl+N`, `Ctrl+K`, `Esc`).
- **E2EE-шаринг чатов (`v: 2`, `AES-256-GCM`)**, совместимый с Android, и **обновления по воздуху** через GitHub Releases.

---

## 📦 Установка (Windows)

1. Перейдите в раздел **[Releases](https://github.com/Milkes06st/astroai-desktop/releases/latest)** и скачайте:
   - **`astroai_1.0.0_x64-setup.exe`** (`4.7 МБ`, рекомендуется) или
   - **`astroai_1.0.0_x64_en-US.msi`** (`6.1 МБ`).
2. Запустите установщик (устанавливается для текущего пользователя без прав администратора).
3. Откройте **«Модели (GGUF)»** → нажмите **«Установить движок»** → скачайте и запустите любую модель, либо сразу откройте **♞ Шахматы**.

---

## 📊 Сравнение

| Возможность | astroai Desktop (Windows) | astroai Mobile (Android) |
|---|---|---|
| Платформа | Windows 10/11 (x64) | Android 8.0+ (`arm64-v8a`) |
| Размер установщика | **4.7 МБ** (Tauri v2) | ~25 МБ (APK) |
| Локальные LLM | `llama-server.exe` (CPU) | `llama-kotlin-android` |
| Шахматы | `astro_gambit_nnue.exe` (`NNUE v9`) | `libastro_gambit.so` (`NNUE v9`) |
| Формулы LaTeX & Мысли | `<think>` + Gemma 4 | `<think>` + Gemma 4 |
| Шаринг чатов и партий | ✅ `astro.zetro.sbs` | ✅ `astro.zetro.sbs` (с фото, E2EE) |

---

## 🏗 Стек и сборка

- **Оболочка:** [Tauri v2](https://tauri.app/) (Rust + WebView2)
- **Шахматный движок:** `engine/astro_gambit_nnue.cpp` (C++20, UCI, статическая сборка MinGW `-O3 -static`)
- **CI/CD:** автоматическая сборка Windows `.exe` / `.msi` и публикация релизов через GitHub Actions (`windows-latest`)

---

## 📄 Лицензия

© 2026 **Milkes06st** ([astro.zetro.sbs](https://astro.zetro.sbs)). **All Rights Reserved** — подробнее в файле [LICENSE](LICENSE).

Без предварительного письменного разрешения правообладателя **запрещено** копировать, распространять, продавать, переупаковывать или ребрендить исходный код, сборки, дизайн, иконки и бренд **astroai**, а также удалять уведомления об авторских правах.

> Отдельно лицензируемые компоненты: шахматный движок **Astro Gambit 1** (`engine/astro_gambit_nnue.cpp` и веса NNUE) распространяется под лицензией **MIT** ([Hugging Face](https://huggingface.co/Milkes0/astro-gambit-1)). Сторонние зависимости (`llama.cpp`, Tauri и др.) остаются под своими исходными лицензиями.
