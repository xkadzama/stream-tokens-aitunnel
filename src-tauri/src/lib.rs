use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use keyring::Entry;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::menu::{ContextMenu, Menu, MenuItem};
use tauri::{AppHandle, Emitter, Manager, RunEvent, State};

const KEYCHAIN_SERVICE: &str = "dev.macxoce.streamtokens";
const KEYCHAIN_ACCOUNT: &str = "api-key";
const PRIMARY_BASE_URL: &str = "https://api.aitunnel.ru/v1";
const MIRROR_BASE_URL: &str = "https://ru-api.aitunnel.ru/v1";
const SETTINGS_FILE: &str = "settings.json";
const MAX_SUGGESTED_POLL_SECS: u64 = 60;

const NOTCH_COLLAPSED_WIDTH: f64 = 204.0;
const NOTCH_COLLAPSED_HEIGHT: f64 = 40.0;
const NOTCH_EXPANDED_WIDTH: f64 = 380.0;
const NOTCH_DEFAULT_EXPANDED_HEIGHT: f64 = 440.0;

/// Where the notch window sits, in logical screen coordinates. Captured from
/// AppKit once on the main thread during startup.
#[derive(Clone, Copy, Default)]
struct NotchGeometry {
    origin_x: f64,
    width: f64,
    top: f64,
}

struct AppState {
    client: Client,
    notch: Mutex<NotchGeometry>,
    notch_expanded: AtomicBool,
}

#[derive(Debug, Serialize)]
struct CommandError {
    message: String,
    status: Option<u16>,
    request_id: Option<String>,
}

impl CommandError {
    fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            status: None,
            request_id: None,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SettingsView {
    base_url: String,
    poll_interval_secs: u64,
    widget_enabled: bool,
    theme: String,
    has_key: bool,
    key_hint: Option<String>,
}

fn default_widget_enabled() -> bool {
    true
}

fn default_theme() -> String {
    "light".to_string()
}

#[derive(Clone, Serialize, Deserialize)]
struct StoredSettings {
    base_url: String,
    poll_interval_secs: u64,
    #[serde(default = "default_widget_enabled")]
    widget_enabled: bool,
    #[serde(default = "default_theme")]
    theme: String,
}

impl Default for StoredSettings {
    fn default() -> Self {
        Self {
            base_url: PRIMARY_BASE_URL.to_string(),
            poll_interval_secs: 3,
            widget_enabled: true,
            theme: default_theme(),
        }
    }
}

impl StoredSettings {
    /// Accept only the two known AITunnel hosts so a saved setting can never
    /// redirect the API key to an arbitrary server.
    fn sanitized(mut self) -> Self {
        if self.base_url != PRIMARY_BASE_URL && self.base_url != MIRROR_BASE_URL {
            self.base_url = PRIMARY_BASE_URL.to_string();
        }
        self.poll_interval_secs = self.poll_interval_secs.clamp(1, MAX_SUGGESTED_POLL_SECS);
        if !matches!(self.theme.as_str(), "light" | "dark" | "system") {
            self.theme = default_theme();
        }
        self
    }
}

#[derive(Deserialize)]
struct RawBalance {
    balance: f64,
    #[serde(default)]
    budget: Option<f64>,
}

#[derive(Serialize)]
struct BalanceView {
    balance: f64,
    budget: Option<f64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DetailsView {
    key_info: Option<Value>,
    today: Option<Value>,
    week: Option<Value>,
    requests: Option<Vec<Value>>,
    errors: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WidgetDetailsView {
    key_info: Option<Value>,
    today: Option<Value>,
    errors: Vec<String>,
}

fn settings_path(app: &AppHandle) -> Result<std::path::PathBuf, CommandError> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| CommandError::new(format!("Не удалось определить каталог настроек: {e}")))?;
    Ok(dir.join(SETTINGS_FILE))
}

fn load_settings(app: &AppHandle) -> StoredSettings {
    let path = match settings_path(app) {
        Ok(path) => path,
        Err(_) => return StoredSettings::default(),
    };
    std::fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str::<StoredSettings>(&raw).ok())
        .map(StoredSettings::sanitized)
        .unwrap_or_default()
}

fn save_stored_settings(app: &AppHandle, settings: &StoredSettings) -> Result<(), CommandError> {
    let path = settings_path(app)?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| CommandError::new(format!("Не удалось создать каталог настроек: {e}")))?;
    }
    let raw = serde_json::to_string_pretty(settings)
        .map_err(|e| CommandError::new(format!("Не удалось сохранить настройки: {e}")))?;
    std::fs::write(path, raw)
        .map_err(|e| CommandError::new(format!("Не удалось записать настройки: {e}")))
}

fn key_entry() -> Result<Entry, CommandError> {
    Entry::new(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT)
        .map_err(|e| CommandError::new(format!("Связка ключей macOS недоступна: {e}")))
}

fn read_api_key() -> Result<Option<String>, CommandError> {
    match key_entry()?.get_password() {
        Ok(secret) => Ok(Some(secret)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(CommandError::new(format!(
            "Не удалось прочитать ключ из связки ключей: {e}"
        ))),
    }
}

fn write_api_key(secret: &str) -> Result<(), CommandError> {
    key_entry()?
        .set_password(secret)
        .map_err(|e| CommandError::new(format!("Не удалось сохранить ключ в связке ключей: {e}")))
}

fn remove_api_key() -> Result<(), CommandError> {
    match key_entry()?.delete_credential() {
        Ok(()) => Ok(()),
        Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(CommandError::new(format!(
            "Не удалось удалить ключ из связки ключей: {e}"
        ))),
    }
}

fn key_hint(secret: &str) -> String {
    let tail: String = secret
        .chars()
        .rev()
        .take(4)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    format!("…{tail}")
}

fn settings_view(stored: &StoredSettings, key: Option<&str>) -> SettingsView {
    SettingsView {
        base_url: stored.base_url.clone(),
        poll_interval_secs: stored.poll_interval_secs,
        widget_enabled: stored.widget_enabled,
        theme: stored.theme.clone(),
        has_key: key.is_some(),
        key_hint: key.map(key_hint),
    }
}

fn sanitize_key(input: &str) -> Result<String, CommandError> {
    let secret = input.trim().to_string();
    let printable = secret.chars().all(|c| c.is_ascii_graphic());
    if !secret.starts_with("sk-aitunnel-") || secret.len() < 24 || !printable {
        return Err(CommandError::new(
            "Это не похоже на ключ AITunnel. Ключ начинается с sk-aitunnel- и не содержит пробелов.",
        ));
    }
    Ok(secret)
}

fn sanitize_timezone(input: &str) -> String {
    let cleaned: String = input
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '_' | '+' | '-'))
        .take(64)
        .collect();
    if cleaned.is_empty() {
        "UTC".to_string()
    } else {
        cleaned
    }
}

fn network_error(error: &reqwest::Error) -> CommandError {
    let message = if error.is_timeout() {
        "AITunnel не ответил вовремя. Проверьте соединение или включите зеркало в настройках."
    } else if error.is_connect() {
        "Не удалось подключиться к AITunnel. Проверьте интернет или включите зеркало в настройках."
    } else {
        "Сетевая ошибка при обращении к AITunnel. Попробуйте ещё раз."
    };
    CommandError::new(message)
}

fn api_error(status: u16, body: &str, header_request_id: Option<String>) -> CommandError {
    let parsed: Option<Value> = serde_json::from_str(body).ok();
    let api_error = parsed.as_ref().and_then(|value| value.get("error"));
    let api_message = api_error
        .and_then(|error| error.get("message"))
        .and_then(Value::as_str)
        .filter(|message| !message.is_empty())
        .map(str::to_string);
    let request_id = api_error
        .and_then(|error| error.get("request_id"))
        .and_then(Value::as_str)
        .map(str::to_string)
        .or(header_request_id);
    let fallback = match status {
        401 => "AITunnel не принял ключ. Проверьте его в настройках.".to_string(),
        403 => "Ключу недоступен этот метод. Для ключа управления нужно право usage:read или billing:read.".to_string(),
        404 => "AITunnel не нашёл запрошенные данные.".to_string(),
        429 => "Слишком много запросов. Приложение повторит попытку позже.".to_string(),
        _ => format!("AITunnel ответил с ошибкой {status}."),
    };
    CommandError {
        message: api_message.unwrap_or(fallback),
        status: Some(status),
        request_id,
    }
}

async fn get_json(
    client: &Client,
    base_url: &str,
    path: &str,
    key: &str,
    query: &[(&str, &str)],
) -> Result<Value, CommandError> {
    let url = format!("{}{}", base_url.trim_end_matches('/'), path);
    let mut request = client
        .get(url)
        .header("Authorization", format!("Bearer {key}"))
        .header("Accept", "application/json");
    if !query.is_empty() {
        request = request.query(query);
    }
    let response = request.send().await.map_err(|e| network_error(&e))?;
    let status = response.status();
    let header_request_id = response
        .headers()
        .get("x-request-id")
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    let body = response.text().await.map_err(|e| network_error(&e))?;
    if status.is_success() {
        serde_json::from_str(&body)
            .map_err(|e| CommandError::new(format!("AITunnel вернул неожиданный ответ: {e}")))
    } else {
        Err(api_error(status.as_u16(), &body, header_request_id))
    }
}

fn require_key() -> Result<String, CommandError> {
    read_api_key()?.ok_or_else(|| CommandError::new("API-ключ не сохранён."))
}

#[tauri::command]
async fn get_settings(app: AppHandle) -> Result<SettingsView, CommandError> {
    let stored = load_settings(&app);
    let key = read_api_key()?;
    Ok(settings_view(&stored, key.as_deref()))
}

fn emit_settings_changed(app: &AppHandle) {
    let _ = app.emit("settings-changed", ());
}

fn set_notch_visible(app: &AppHandle, visible: bool) {
    if let Some(window) = app.get_webview_window("notch") {
        if visible {
            let _ = window.show();
        } else {
            let _ = window.hide();
        }
    }
}

#[tauri::command]
async fn save_settings(
    app: AppHandle,
    base_url: String,
    poll_interval_secs: u64,
    widget_enabled: bool,
    theme: String,
) -> Result<SettingsView, CommandError> {
    let base = base_url.trim().trim_end_matches('/').to_string();
    if base != PRIMARY_BASE_URL && base != MIRROR_BASE_URL {
        return Err(CommandError::new(
            "Неизвестный адрес API. Доступны основной адрес и зеркало AITunnel.",
        ));
    }
    if !(1..=MAX_SUGGESTED_POLL_SECS).contains(&poll_interval_secs) {
        return Err(CommandError::new(
            "Интервал опроса должен быть от 1 до 60 секунд.",
        ));
    }
    let normalized_theme = theme.trim().to_lowercase();
    if !matches!(normalized_theme.as_str(), "light" | "dark" | "system") {
        return Err(CommandError::new("Неизвестная тема интерфейса."));
    }
    let stored = StoredSettings {
        base_url: base,
        poll_interval_secs,
        widget_enabled,
        theme: normalized_theme,
    };
    save_stored_settings(&app, &stored)?;
    set_notch_visible(&app, widget_enabled);
    emit_settings_changed(&app);
    let key = read_api_key()?;
    Ok(settings_view(&stored, key.as_deref()))
}

#[tauri::command]
async fn save_api_key(app: AppHandle, key: String) -> Result<SettingsView, CommandError> {
    let secret = sanitize_key(&key)?;
    write_api_key(&secret)?;
    let stored = load_settings(&app);
    emit_settings_changed(&app);
    Ok(settings_view(&stored, Some(&secret)))
}

#[tauri::command]
async fn delete_api_key(app: AppHandle) -> Result<SettingsView, CommandError> {
    remove_api_key()?;
    let stored = load_settings(&app);
    emit_settings_changed(&app);
    Ok(settings_view(&stored, None))
}

#[tauri::command]
async fn get_balance(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<BalanceView, CommandError> {
    let stored = load_settings(&app);
    let key = require_key()?;
    let value = get_json(&state.client, &stored.base_url, "/aitunnel/balance", &key, &[]).await?;
    let raw: RawBalance = serde_json::from_value(value)
        .map_err(|e| CommandError::new(format!("Неожиданный формат ответа баланса: {e}")))?;
    Ok(BalanceView {
        balance: raw.balance,
        budget: raw.budget,
    })
}

#[tauri::command]
async fn get_details(
    app: AppHandle,
    state: State<'_, AppState>,
    timezone: String,
) -> Result<DetailsView, CommandError> {
    let stored = load_settings(&app);
    let key = require_key()?;
    let tz = sanitize_timezone(&timezone);
    let client = &state.client;
    let base = &stored.base_url;
    let today_query = [("period", "today"), ("timezone", tz.as_str())];
    let week_query = [
        ("period", "7d"),
        ("timezone", tz.as_str()),
        ("group_by", "day"),
    ];
    let requests_query = [("limit", "25")];

    let (key_info, today, week, requests) = tokio::join!(
        get_json(client, base, "/aitunnel/key", &key, &[]),
        get_json(client, base, "/aitunnel/usage", &key, &today_query),
        get_json(client, base, "/aitunnel/usage", &key, &week_query),
        get_json(client, base, "/aitunnel/requests", &key, &requests_query),
    );

    let mut errors = Vec::new();

    let key_info_value = match key_info {
        Ok(value) => Some(value),
        // A management key has no per-key settings at this endpoint.
        Err(error) if error.status == Some(403) => None,
        Err(error) => {
            errors.push(format!("Ключ: {}", error.message));
            None
        }
    };
    let today_value = match today {
        Ok(value) => Some(value),
        Err(error) => {
            errors.push(format!("Расход за сегодня: {}", error.message));
            None
        }
    };
    let week_value = match week {
        Ok(value) => Some(value),
        Err(error) => {
            errors.push(format!("Расход за неделю: {}", error.message));
            None
        }
    };
    let requests_value = match requests {
        Ok(value) => Some(
            value
                .get("data")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default(),
        ),
        Err(error) => {
            errors.push(format!("Журнал запросов: {}", error.message));
            None
        }
    };

    Ok(DetailsView {
        key_info: key_info_value,
        today: today_value,
        week: week_value,
        requests: requests_value,
        errors,
    })
}

#[tauri::command]
async fn get_widget_details(
    app: AppHandle,
    state: State<'_, AppState>,
    timezone: String,
) -> Result<WidgetDetailsView, CommandError> {
    let stored = load_settings(&app);
    let key = require_key()?;
    let tz = sanitize_timezone(&timezone);
    let client = &state.client;
    let base = &stored.base_url;
    let today_query = [("period", "today"), ("timezone", tz.as_str())];
    let (key_info, today) = tokio::join!(
        get_json(client, base, "/aitunnel/key", &key, &[]),
        get_json(client, base, "/aitunnel/usage", &key, &today_query),
    );

    let mut errors = Vec::new();
    let key_info_value = match key_info {
        Ok(value) => Some(value),
        // A management key has no per-key settings at this endpoint.
        Err(error) if error.status == Some(403) => None,
        Err(error) => {
            errors.push(format!("Ключ: {}", error.message));
            None
        }
    };
    let today_value = match today {
        Ok(value) => Some(value),
        Err(error) => {
            errors.push(format!("Расход за сегодня: {}", error.message));
            None
        }
    };

    Ok(WidgetDetailsView {
        key_info: key_info_value,
        today: today_value,
        errors,
    })
}

#[cfg(target_os = "macos")]
fn configure_notch_window(app: &AppHandle) -> Result<(), CommandError> {
    let window = app
        .get_webview_window("notch")
        .ok_or_else(|| CommandError::new("Окно виджета не найдено."))?;

    use objc2::MainThreadMarker;
    use objc2_app_kit::{
        NSScreen, NSStatusWindowLevel, NSWindow, NSWindowCollectionBehavior,
    };

    let ptr = window
        .ns_window()
        .map_err(|e| CommandError::new(format!("Не удалось получить окно виджета: {e}")))?
        as *mut NSWindow;
    unsafe {
        let ns_window: &NSWindow = &*ptr;
        ns_window.setLevel(NSStatusWindowLevel);
        ns_window.setCollectionBehavior(
            NSWindowCollectionBehavior::CanJoinAllSpaces
                | NSWindowCollectionBehavior::Stationary
                | NSWindowCollectionBehavior::FullScreenAuxiliary
                | NSWindowCollectionBehavior::IgnoresCycle,
        );
        ns_window.setHasShadow(false);
        ns_window.setOpaque(false);
        ns_window.setMovableByWindowBackground(false);
    }

    let mtm = MainThreadMarker::new()
        .ok_or_else(|| CommandError::new("Виджет можно настроить только в главном потоке."))?;
    let screens = NSScreen::screens(mtm);
    let primary_height = screens
        .firstObject()
        .map(|screen| screen.frame().size.height)
        .unwrap_or(0.0);

    // Prefer the built-in display with a notch (AppKit reports a non-zero top
    // safe-area inset for it), otherwise use the main screen.
    let mut chosen = None;
    for index in 0..screens.count() {
        let screen = screens.objectAtIndex(index);
        if screen.safeAreaInsets().top > 0.0 {
            chosen = Some(screen);
            break;
        }
    }
    let screen = chosen
        .or_else(|| NSScreen::mainScreen(mtm))
        .or_else(|| screens.firstObject())
        .ok_or_else(|| CommandError::new("Не удалось определить основной экран."))?;

    let frame = screen.frame();
    let visible = screen.visibleFrame();
    let menu_bar_height = (frame.size.height - visible.size.height - visible.origin.y).max(0.0);
    let top_offset = primary_height - (frame.origin.y + frame.size.height);
    let geometry = NotchGeometry {
        origin_x: frame.origin.x,
        width: frame.size.width,
        // The window has a 4px transparent margin; this puts the visible pill
        // 2px below the menu bar (under the notch).
        top: top_offset + (menu_bar_height - 2.0).max(0.0),
    };
    *app.state::<AppState>()
        .notch
        .lock()
        .map_err(|_| CommandError::new("Не удалось сохранить геометрию виджета."))? = geometry;

    apply_notch_layout(app, false, None)
}

#[cfg(not(target_os = "macos"))]
fn configure_notch_window(_app: &AppHandle) -> Result<(), CommandError> {
    Ok(())
}

fn apply_notch_layout(
    app: &AppHandle,
    expanded: bool,
    height: Option<f64>,
) -> Result<(), CommandError> {
    let window = app
        .get_webview_window("notch")
        .ok_or_else(|| CommandError::new("Окно виджета не найдено."))?;
    let geometry = app
        .state::<AppState>()
        .notch
        .lock()
        .map(|geometry| *geometry)
        .map_err(|_| CommandError::new("Не удалось прочитать геометрию виджета."))?;

    let width = if expanded {
        NOTCH_EXPANDED_WIDTH
    } else {
        NOTCH_COLLAPSED_WIDTH
    };
    let window_height = if expanded {
        height
            .unwrap_or(NOTCH_DEFAULT_EXPANDED_HEIGHT)
            .clamp(160.0, 900.0)
    } else {
        NOTCH_COLLAPSED_HEIGHT
    };
    let x = geometry.origin_x + (geometry.width - width) / 2.0;
    let y = geometry.top;

    window
        .set_size(tauri::LogicalSize::new(width, window_height))
        .map_err(|e| CommandError::new(format!("Не удалось изменить размер виджета: {e}")))?;
    window
        .set_position(tauri::LogicalPosition::new(x, y))
        .map_err(|e| CommandError::new(format!("Не удалось переместить виджет: {e}")))?;
    app.state::<AppState>()
        .notch_expanded
        .store(expanded, Ordering::SeqCst);
    Ok(())
}

#[tauri::command]
fn set_notch_layout(
    app: AppHandle,
    expanded: bool,
    height: Option<f64>,
) -> Result<(), CommandError> {
    apply_notch_layout(&app, expanded, height)
}

#[tauri::command]
fn show_main_window(app: AppHandle, open_settings: Option<bool>) -> Result<(), CommandError> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| CommandError::new("Главное окно не найдено."))?;
    let _ = window.unminimize();
    window
        .show()
        .map_err(|e| CommandError::new(format!("Не удалось показать окно: {e}")))?;
    window
        .set_focus()
        .map_err(|e| CommandError::new(format!("Не удалось сфокусировать окно: {e}")))?;
    if open_settings.unwrap_or(false) {
        let _ = window.emit("open-settings", ());
    }
    Ok(())
}

#[tauri::command]
async fn show_widget_menu(app: AppHandle) -> Result<(), CommandError> {
    let webview_window = app
        .get_webview_window("notch")
        .ok_or_else(|| CommandError::new("Окно виджета не найдено."))?;
    let window = webview_window.as_ref().window();
    let quit_item = MenuItem::with_id(
        &app,
        "widget-quit",
        "Завершить работу приложения",
        true,
        None::<&str>,
    )
    .map_err(|e| CommandError::new(format!("Не удалось создать меню виджета: {e}")))?;
    let menu = Menu::with_items(&app, &[&quit_item])
        .map_err(|e| CommandError::new(format!("Не удалось создать меню виджета: {e}")))?;
    menu.popup(window)
        .map_err(|e| CommandError::new(format!("Не удалось показать меню виджета: {e}")))
}

#[tauri::command]
fn set_window_theme(app: AppHandle, theme: String) -> Result<(), CommandError> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| CommandError::new("Главное окно не найдено."))?;
    let native_theme = match theme.as_str() {
        "dark" => Some(tauri::Theme::Dark),
        "light" => Some(tauri::Theme::Light),
        _ => None,
    };
    window
        .set_theme(native_theme)
        .map_err(|e| CommandError::new(format!("Не удалось переключить тему окна: {e}")))
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    app.exit(0);
}

pub fn run() {
    let client = Client::builder()
        .user_agent("StreamTokens/0.1")
        .timeout(Duration::from_secs(15))
        .connect_timeout(Duration::from_secs(6))
        .build()
        .expect("failed to build HTTP client");

    tauri::Builder::default()
        .manage(AppState {
            client,
            notch: Mutex::new(NotchGeometry::default()),
            notch_expanded: AtomicBool::new(false),
        })
        .setup(|app| {
            // An accessory app has no Dock icon but its overlay windows stay
            // visible over full-screen apps and across Spaces.
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);

            // Windows are configured with `create: false`; create them only
            // after the activation policy is switched so that the overlay
            // keeps its "all Spaces" membership.
            let window_configs = app.config().app.windows.clone();
            for window_config in &window_configs {
                tauri::WebviewWindowBuilder::from_config(app.handle(), window_config)?.build()?;
            }

            if let Err(error) = configure_notch_window(app.handle()) {
                eprintln!("notch widget setup: {}", error.message);
            }
            let stored = load_settings(app.handle());
            if let Some(window) = app.get_webview_window("notch") {
                if stored.widget_enabled {
                    if let Err(error) = window.show() {
                        eprintln!("notch widget show: {error}");
                    }
                } else {
                    let _ = window.hide();
                }
            }
            // Showing a window can reset its Space membership; re-apply the
            // AppKit level and collection behavior after it is on screen.
            #[cfg(target_os = "macos")]
            if let Err(error) = configure_notch_window(app.handle()) {
                eprintln!("notch widget setup (after show): {}", error.message);
            }
            // Showing the notch window makes it key; hand focus back to the
            // main window so the app opens like a normal window.
            if let Some(main) = app.get_webview_window("main") {
                let native_theme = match stored.theme.as_str() {
                    "dark" => Some(tauri::Theme::Dark),
                    "light" => Some(tauri::Theme::Light),
                    _ => None,
                };
                let _ = main.set_theme(native_theme);
                let _ = main.set_focus();
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "notch" {
                if let tauri::WindowEvent::Focused(false) = event {
                    let _ = window.emit("notch-blur", ());
                }
            }
        })
        .on_menu_event(|app, event| {
            if event.id().as_ref() == "widget-quit" {
                app.exit(0);
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_settings,
            save_settings,
            save_api_key,
            delete_api_key,
            get_balance,
            get_details,
            get_widget_details,
            set_notch_layout,
            show_main_window,
            show_widget_menu,
            set_window_theme,
            quit_app
        ])
        .build(tauri::generate_context!())
        .expect("error while building Stream Tokens")
        .run(|app, event| {
            if let RunEvent::Reopen {
                has_visible_windows: false,
                ..
            } = event
            {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.unminimize();
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            }
        });
}
