#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::{Deserialize, Serialize};
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

const CREATE_NO_WINDOW: u32 = 0x08000000;
const HF_CONFIG_URL: &str = "https://huggingface.co/Milkes0/astro-gambit-1/resolve/main/config.json";
const HF_NNUE_URL: &str = "https://huggingface.co/Milkes0/astro-gambit-1/resolve/main/models/astro_gambit_nnue_v9.bin?download=true";
const MODELS_API_URL: &str = "https://astro.zetro.sbs/api/models.json";
const SHARE_API_URL: &str = "https://astro.zetro.sbs/api/share";
const LLM_PORT: u16 = 18432;

#[derive(Serialize)]
struct UpdateInfo {
    available: bool,
    version: String,
    notes: String,
    download_url: String,
    asset_name: String,
}

#[derive(Deserialize)]
struct GhLatestRelease {
    tag_name: String,
    body: Option<String>,
    assets: Vec<GhAsset>,
}

struct AppState {
    llm_child: Mutex<Option<Child>>,
    llm_model: Mutex<Option<String>>,
    pending_share_url: Mutex<Option<String>>,
}

#[derive(Serialize)]
struct AppPaths {
    base: String,
    models: String,
    bin: String,
    chess: String,
}

#[derive(Serialize, Clone)]
struct DownloadProgress {
    id: String,
    progress: f32,
    downloaded: u64,
    total: u64,
    label: String,
}

#[derive(Serialize)]
struct ChessSearchResult {
    bestmove: String,
    score_white_cp: i32,
    depth: i32,
    nodes: u64,
    nps: u64,
}

#[derive(Serialize)]
struct NnueStatus {
    loaded: bool,
    source: String,
    path: String,
}

#[derive(Serialize)]
struct LlmStatus {
    installed: bool,
    running: bool,
    model: Option<String>,
    endpoint: String,
}

#[derive(Deserialize)]
struct GhRelease {
    assets: Vec<GhAsset>,
}

#[derive(Deserialize)]
struct GhAsset {
    name: String,
    browser_download_url: String,
}

fn data_dir() -> PathBuf {
    let base = dirs::data_local_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("AstroAI");
    let _ = fs::create_dir_all(base.join("models"));
    let _ = fs::create_dir_all(base.join("bin"));
    let _ = fs::create_dir_all(base.join("chess"));
    base
}

fn find_resource(app: &AppHandle, name: &str) -> Option<PathBuf> {
    if let Ok(res_dir) = app.path().resource_dir() {
        let p = res_dir.join("resources").join(name);
        if p.exists() {
            return Some(p);
        }
        let p2 = res_dir.join(name);
        if p2.exists() {
            return Some(p2);
        }
    }
    let dev = PathBuf::from("src-tauri/resources").join(name);
    if dev.exists() {
        return Some(dev);
    }
    None
}

fn hide_window(cmd: &mut Command) {
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let _ = cmd;
}

fn http_client() -> reqwest::blocking::Client {
    reqwest::blocking::Client::builder()
        .user_agent("AstroAI-Desktop/1.0.0 (huggingface_hub)")
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .unwrap_or_else(|_| reqwest::blocking::Client::new())
}

#[tauri::command]
fn get_app_paths() -> AppPaths {
    let base = data_dir();
    AppPaths {
        base: base.to_string_lossy().to_string(),
        models: base.join("models").to_string_lossy().to_string(),
        bin: base.join("bin").to_string_lossy().to_string(),
        chess: base.join("chess").to_string_lossy().to_string(),
    }
}

#[tauri::command]
fn fetch_remote_models() -> Result<String, String> {
    let resp = http_client()
        .get(MODELS_API_URL)
        .send()
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status()));
    }
    resp.text().map_err(|e| e.to_string())
}

#[tauri::command]
fn list_local_models() -> Vec<String> {
    let dir = data_dir().join("models");
    let mut out = Vec::new();
    if let Ok(entries) = fs::read_dir(dir) {
        for e in entries.flatten() {
            let p = e.path();
            if p.extension().and_then(|s| s.to_str()) == Some("gguf") {
                if let Some(name) = p.file_name().and_then(|s| s.to_str()) {
                    out.push(name.to_string());
                }
            }
        }
    }
    out.sort();
    out
}

#[tauri::command]
fn delete_model(filename: String) -> Result<(), String> {
    let safe = PathBuf::from(&filename)
        .file_name()
        .ok_or("Invalid filename")?
        .to_os_string();
    let p = data_dir().join("models").join(safe);
    if p.exists() {
        fs::remove_file(p).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
async fn download_model(
    app: AppHandle,
    id: String,
    url: String,
    filename: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let safe = PathBuf::from(&filename)
            .file_name()
            .ok_or("Invalid filename")?
            .to_os_string();
        let target = data_dir().join("models").join(&safe);
        let tmp = data_dir().join("models").join(format!("{}.part", safe.to_string_lossy()));

        let client = reqwest::blocking::Client::builder()
            .user_agent("AstroAI-Desktop/1.0.0")
            .timeout(std::time::Duration::from_secs(600))
            .build()
            .map_err(|e| e.to_string())?;

        let mut resp = client.get(&url).send().map_err(|e| e.to_string())?;
        if !resp.status().is_success() {
            return Err(format!("HTTP {}", resp.status()));
        }
        let total = resp.content_length().unwrap_or(0);
        let mut file = File::create(&tmp).map_err(|e| e.to_string())?;
        let mut buf = [0u8; 64 * 1024];
        let mut downloaded: u64 = 0;
        let mut last_emit: u64 = 0;

        loop {
            let n = resp.read(&mut buf).map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            file.write_all(&buf[..n]).map_err(|e| e.to_string())?;
            downloaded += n as u64;
            if downloaded - last_emit > 512 * 1024 || downloaded == total {
                last_emit = downloaded;
                let progress = if total > 0 {
                    downloaded as f32 / total as f32
                } else {
                    0.0
                };
                let _ = app.emit(
                    "model-progress",
                    DownloadProgress {
                        id: id.clone(),
                        progress,
                        downloaded,
                        total,
                        label: format!(
                            "{:.1} / {:.1} MB",
                            downloaded as f64 / 1_048_576.0,
                            total as f64 / 1_048_576.0
                        ),
                    },
                );
            }
        }
        drop(file);
        if target.exists() {
            let _ = fs::remove_file(&target);
        }
        fs::rename(&tmp, &target).map_err(|e| e.to_string())?;
        Ok(target.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn ensure_nnue_weights(app: AppHandle, force: bool) -> Result<NnueStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = data_dir().join("chess");
        let target = dir.join("astro_gambit_nnue_v9.bin");
        let flag = dir.join("astro_gambit_nnue_v9.hf.ok");
        let mut source = "huggingface".to_string();

        let need_hf = force || !flag.exists() || !target.exists() || fs::metadata(&target).map(|m| m.len()).unwrap_or(0) < 100_000;
        if need_hf {
            let client = http_client();
            // Request config.json first so HuggingFace reliably tracks downloads
            let _ = client
                .get(HF_CONFIG_URL)
                .header("Cache-Control", "no-cache")
                .send()
                .and_then(|r| r.bytes());

            let dl_ok = client
                .get(HF_NNUE_URL)
                .header("Cache-Control", "no-cache")
                .send()
                .and_then(|mut r| {
                    if !r.status().is_success() {
                        return Err(r.error_for_status().unwrap_err());
                    }
                    let mut bytes = Vec::new();
                    r.read_to_end(&mut bytes).ok();
                    Ok(bytes)
                })
                .ok()
                .filter(|b| b.len() >= 100_000)
                .and_then(|b| {
                    let tmp = dir.join("astro_gambit_nnue_v9.bin.tmp");
                    fs::write(&tmp, &b).ok()?;
                    if target.exists() {
                        let _ = fs::remove_file(&target);
                    }
                    fs::rename(&tmp, &target).ok()?;
                    let _ = fs::write(&flag, "ok");
                    Some(())
                })
                .is_some();

            if !dl_ok {
                source = "bundled".to_string();
            }
        }

        if !target.exists() || fs::metadata(&target).map(|m| m.len()).unwrap_or(0) < 100_000 {
            if let Some(res) = find_resource(&app, "astro_gambit_nnue_v9.bin") {
                let _ = fs::copy(&res, &target);
                source = "bundled".to_string();
            }
        }

        let loaded = target.exists() && fs::metadata(&target).map(|m| m.len()).unwrap_or(0) >= 100_000;
        Ok(NnueStatus {
            loaded,
            source: if loaded { source } else { "pesto".to_string() },
            path: target.to_string_lossy().to_string(),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

fn spawn_chess_engine(app: &AppHandle) -> Result<(Child, String), String> {
    let exe_name = if cfg!(target_os = "windows") {
        "astro_gambit_nnue.exe"
    } else {
        "astro_gambit_nnue"
    };
    let exe = find_resource(app, exe_name)
        .ok_or_else(|| format!("Движок {} не найден", exe_name))?;
    let model = data_dir().join("chess").join("astro_gambit_nnue_v9.bin");
    let mut cmd = Command::new(&exe);
    if model.exists() {
        cmd.arg("--model").arg(&model).arg("--nn-weight").arg("100");
    }
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    hide_window(&mut cmd);
    let child = cmd.spawn().map_err(|e| e.to_string())?;
    Ok((child, model.to_string_lossy().to_string()))
}

#[tauri::command]
async fn chess_best_move(
    app: AppHandle,
    moves: Vec<String>,
    max_depth: i32,
    movetime_ms: i32,
    side_to_move: String,
) -> Result<ChessSearchResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (mut child, _) = spawn_chess_engine(&app)?;
        let mut stdin = child.stdin.take().ok_or("No stdin")?;
        let stdout = child.stdout.take().ok_or("No stdout")?;
        let reader = BufReader::new(stdout);

        writeln!(stdin, "uci").ok();
        writeln!(stdin, "isready").ok();
        if moves.is_empty() {
            writeln!(stdin, "position startpos").ok();
        } else {
            writeln!(stdin, "position startpos moves {}", moves.join(" ")).ok();
        }
        writeln!(
            stdin,
            "go depth {} movetime {}",
            max_depth.clamp(1, 20),
            movetime_ms.clamp(40, 5000)
        )
        .ok();
        stdin.flush().ok();

        let mut bestmove = String::new();
        let mut score_stm: i32 = 0;
        let mut depth: i32 = 1;
        let mut nodes: u64 = 0;
        let mut nps: u64 = 0;

        for line in reader.lines().flatten() {
            if line.starts_with("info ") {
                let toks: Vec<&str> = line.split_whitespace().collect();
                let mut i = 0;
                while i < toks.len() {
                    match toks[i] {
                        "depth" if i + 1 < toks.len() => {
                            depth = toks[i + 1].parse().unwrap_or(depth);
                            i += 1;
                        }
                        "nodes" if i + 1 < toks.len() => {
                            nodes = toks[i + 1].parse().unwrap_or(nodes);
                            i += 1;
                        }
                        "nps" if i + 1 < toks.len() => {
                            nps = toks[i + 1].parse().unwrap_or(nps);
                            i += 1;
                        }
                        "score" if i + 2 < toks.len() => {
                            if toks[i + 1] == "cp" {
                                score_stm = toks[i + 2].parse().unwrap_or(score_stm);
                            } else if toks[i + 1] == "mate" {
                                let m: i32 = toks[i + 2].parse().unwrap_or(0);
                                score_stm = if m > 0 { 30000 - m * 2 } else { -30000 - m * 2 };
                            }
                            i += 2;
                        }
                        _ => {}
                    }
                    i += 1;
                }
            } else if line.starts_with("bestmove ") {
                bestmove = line.split_whitespace().nth(1).unwrap_or("").to_string();
                break;
            }
        }

        writeln!(stdin, "quit").ok();
        let _ = child.wait();

        let score_white_cp = if side_to_move == "b" { -score_stm } else { score_stm };
        Ok(ChessSearchResult {
            bestmove,
            score_white_cp,
            depth,
            nodes,
            nps,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn share_payload(json_str: String) -> Result<String, String> {
    let resp = http_client()
        .post(SHARE_API_URL)
        .header("Content-Type", "application/json; charset=utf-8")
        .body(json_str)
        .send()
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status()));
    }
    resp.text().map_err(|e| e.to_string())
}

#[tauri::command]
fn llm_status(state: State<'_, AppState>) -> LlmStatus {
    let exe_name = if cfg!(target_os = "windows") {
        "llama-server.exe"
    } else {
        "llama-server"
    };
    let installed = data_dir().join("bin").join(exe_name).exists();
    let mut running = false;
    if let Ok(mut guard) = state.llm_child.lock() {
        if let Some(child) = guard.as_mut() {
            running = matches!(child.try_wait(), Ok(None));
            if !running {
                *guard = None;
            }
        }
    }
    let model = state.llm_model.lock().ok().and_then(|g| g.clone());
    LlmStatus {
        installed,
        running,
        model: if running { model } else { None },
        endpoint: format!("http://127.0.0.1:{}", LLM_PORT),
    }
}

#[tauri::command]
async fn llm_install(app: AppHandle, backend: Option<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let client = reqwest::blocking::Client::builder()
            .user_agent("AstroAI-Desktop/1.0.4")
            .timeout(std::time::Duration::from_secs(300))
            .build()
            .map_err(|e| e.to_string())?;

        let releases: Vec<GhRelease> = client
            .get("https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=10")
            .send()
            .map_err(|e| e.to_string())?
            .json()
            .map_err(|e| e.to_string())?;

        let want_cpu = backend.as_deref() == Some("cpu");
        let asset = releases
            .iter()
            .flat_map(|r| r.assets.iter())
            .find(|a| {
                if want_cpu {
                    a.name.contains("bin-win-cpu-x64.zip") || a.name.contains("bin-win-avx2-x64.zip")
                } else {
                    a.name.contains("bin-win-vulkan-x64.zip")
                }
            })
            .or_else(|| {
                releases
                    .iter()
                    .flat_map(|r| r.assets.iter())
                    .find(|a| a.name.contains("bin-win-cpu-x64.zip") || a.name.contains("bin-win-x64.zip"))
            })
            .ok_or("Не найден Windows-архив llama.cpp в последних релизах")?;

        let _ = app.emit(
            "llm-install-progress",
            format!("Скачиваю {}...", asset.name),
        );

        let zip_bytes = client
            .get(&asset.browser_download_url)
            .send()
            .map_err(|e| e.to_string())?
            .bytes()
            .map_err(|e| e.to_string())?;

        let _ = app.emit("llm-install-progress", "Распаковываю llama-server.exe...");

        let bin_dir = data_dir().join("bin");
        let cursor = std::io::Cursor::new(zip_bytes);
        let mut archive = zip::ZipArchive::new(cursor).map_err(|e| e.to_string())?;
        for i in 0..archive.len() {
            let mut f = archive.by_index(i).map_err(|e| e.to_string())?;
            if f.is_dir() {
                continue;
            }
            if let Some(name) = f.enclosed_name().and_then(|p| p.file_name().map(|s| s.to_os_string())) {
                let out_path = bin_dir.join(name);
                let mut out_file = File::create(out_path).map_err(|e| e.to_string())?;
                std::io::copy(&mut f, &mut out_file).map_err(|e| e.to_string())?;
            }
        }
        let _ = app.emit("llm-install-progress", "Готово");
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn llm_start(
    state: State<'_, AppState>,
    model_filename: String,
    ctx_size: u32,
    threads: u32,
    gpu_layers: Option<u32>,
) -> Result<String, String> {
    let exe_name = if cfg!(target_os = "windows") {
        "llama-server.exe"
    } else {
        "llama-server"
    };
    let bin = data_dir().join("bin").join(exe_name);
    if !bin.exists() {
        return Err("llama-server.exe не установлен — нажмите «Установить движок»".into());
    }
    let safe = PathBuf::from(&model_filename)
        .file_name()
        .ok_or("Invalid model filename")?
        .to_os_string();
    let model_path = data_dir().join("models").join(safe);
    if !model_path.exists() {
        return Err("Файл модели не найден".into());
    }

    if let Ok(mut guard) = state.llm_child.lock() {
        if let Some(mut prev) = guard.take() {
            let _ = prev.kill();
            let _ = prev.wait();
        }
    }

    let ngl = gpu_layers.unwrap_or(0).min(999);
    let mut cmd = Command::new(&bin);
    cmd.arg("-m")
        .arg(&model_path)
        .arg("--host")
        .arg("127.0.0.1")
        .arg("--port")
        .arg(LLM_PORT.to_string())
        .arg("-c")
        .arg(ctx_size.clamp(1024, 32768).to_string())
        .arg("-t")
        .arg(threads.clamp(1, 32).to_string())
        .arg("-ngl")
        .arg(ngl.to_string())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    hide_window(&mut cmd);

    let child = cmd.spawn().map_err(|e| e.to_string())?;
    if let Ok(mut guard) = state.llm_child.lock() {
        *guard = Some(child);
    }
    if let Ok(mut m) = state.llm_model.lock() {
        *m = Some(model_filename);
    }
    Ok(format!("http://127.0.0.1:{}", LLM_PORT))
}

#[tauri::command]
fn llm_stop(state: State<'_, AppState>) {
    if let Ok(mut guard) = state.llm_child.lock() {
        if let Some(mut child) = guard.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
    if let Ok(mut m) = state.llm_model.lock() {
        *m = None;
    }
}

#[tauri::command]
fn take_pending_share(state: State<'_, AppState>) -> Option<String> {
    state.pending_share_url.lock().ok().and_then(|mut g| g.take())
}

#[tauri::command]
fn fetch_shared_item(share_id: String) -> Result<String, String> {
    let clean: String = share_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    if clean.len() < 6 || clean.len() > 64 {
        return Err("Некорректный идентификатор".into());
    }
    let url = format!("{}/{}", SHARE_API_URL, clean);
    let resp = http_client().get(&url).send().map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status()));
    }
    resp.text().map_err(|e| e.to_string())
}

fn parse_version_tuple(v: &str) -> (u32, u32, u32) {
    let s = v.trim().trim_start_matches('v').trim_start_matches('V');
    let mut it = s.split('.').map(|p| p.parse::<u32>().unwrap_or(0));
    (
        it.next().unwrap_or(0),
        it.next().unwrap_or(0),
        it.next().unwrap_or(0),
    )
}

#[tauri::command]
async fn check_desktop_update() -> Result<UpdateInfo, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let rel: GhLatestRelease = http_client()
            .get("https://api.github.com/repos/Milkes06st/astroai-desktop/releases/latest")
            .send()
            .map_err(|e| e.to_string())?
            .json()
            .map_err(|e| e.to_string())?;

        let current = env!("CARGO_PKG_VERSION");
        let available = parse_version_tuple(&rel.tag_name) > parse_version_tuple(current);
        let asset = rel
            .assets
            .iter()
            .find(|a| a.name.ends_with("-setup.exe"))
            .or_else(|| rel.assets.iter().find(|a| a.name.ends_with(".exe")));

        Ok(UpdateInfo {
            available: available && asset.is_some(),
            version: rel.tag_name.trim_start_matches('v').to_string(),
            notes: rel.body.unwrap_or_default(),
            download_url: asset.map(|a| a.browser_download_url.clone()).unwrap_or_default(),
            asset_name: asset.map(|a| a.name.clone()).unwrap_or_default(),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn install_desktop_update(app: AppHandle, download_url: String, asset_name: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let safe = PathBuf::from(&asset_name)
            .file_name()
            .map(|s| s.to_os_string())
            .unwrap_or_else(|| std::ffi::OsString::from("astroai-setup.exe"));
        let target = std::env::temp_dir().join(safe);
        let client = reqwest::blocking::Client::builder()
            .user_agent("AstroAI-Desktop/1.0.5")
            .timeout(std::time::Duration::from_secs(180))
            .build()
            .map_err(|e| e.to_string())?;
        let mut resp = client.get(&download_url).send().map_err(|e| e.to_string())?;
        if !resp.status().is_success() {
            return Err(format!("HTTP {}", resp.status()));
        }
        let mut file = File::create(&target).map_err(|e| e.to_string())?;
        std::io::copy(&mut resp, &mut file).map_err(|e| e.to_string())?;
        drop(file);

        let mut cmd = Command::new(&target);
        hide_window(&mut cmd);
        cmd.spawn().map_err(|e| e.to_string())?;
        app.exit(0);
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(target_os = "windows")]
fn register_protocol_handler() {
    if let Ok(exe) = std::env::current_exe() {
        let exe_str = exe.to_string_lossy().to_string();
        let open_cmd = format!("\"{}\" \"%1\"", exe_str);
        let mut c1 = Command::new("reg");
        c1.args(["add", r"HKCU\Software\Classes\astroai", "/ve", "/d", "URL:astroai Protocol", "/f"]);
        hide_window(&mut c1);
        let _ = c1.status();
        let mut c2 = Command::new("reg");
        c2.args(["add", r"HKCU\Software\Classes\astroai", "/v", "URL Protocol", "/d", "", "/f"]);
        hide_window(&mut c2);
        let _ = c2.status();
        let mut c3 = Command::new("reg");
        c3.args(["add", r"HKCU\Software\Classes\astroai\shell\open\command", "/ve", "/d", &open_cmd, "/f"]);
        hide_window(&mut c3);
        let _ = c3.status();
    }
}

#[cfg(not(target_os = "windows"))]
fn register_protocol_handler() {}

fn main() {
    register_protocol_handler();
    let initial_share = std::env::args().skip(1).find(|a| a.starts_with("astroai://"));

    tauri::Builder::default()
        .manage(AppState {
            llm_child: Mutex::new(None),
            llm_model: Mutex::new(None),
            pending_share_url: Mutex::new(initial_share),
        })
        .invoke_handler(tauri::generate_handler![
            get_app_paths,
            fetch_remote_models,
            list_local_models,
            download_model,
            delete_model,
            ensure_nnue_weights,
            chess_best_move,
            share_payload,
            llm_status,
            llm_install,
            llm_start,
            llm_stop,
            take_pending_share,
            fetch_shared_item,
            check_desktop_update,
            install_desktop_update,
        ])
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Destroyed = event {
                let state = window.state::<AppState>();
                if let Ok(mut guard) = state.llm_child.lock() {
                    if let Some(mut child) = guard.take() {
                        let _ = child.kill();
                        let _ = child.wait();
                    }
                };
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running astroai desktop");
}
