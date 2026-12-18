use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tauri::Emitter;
// Learn more about Tauri commands at https://tauri.app/develop/calling-rust/
#[cfg(desktop)]
use tauri::Manager;

const OAUTH_CALLBACK_TIMEOUT: Duration = Duration::from_secs(300);

const CALLBACK_HTML: &str = r#"<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Inkwell</title>
<style>
  body {
    margin: 0;
    min-height: 100vh;
    display: grid;
    place-items: center;
    background: #1f1f1f;
    color: #f2f2f2;
    font-family: "Segoe UI", system-ui, sans-serif;
  }
  main { max-width: 420px; padding: 24px; text-align: center; }
  h1 { margin: 0 0 10px; font-size: 22px; }
  p { margin: 0; color: rgba(255, 255, 255, 0.68); line-height: 1.5; }
</style>
</head>
<body>
<main>
  <h1>Return to Inkwell</h1>
  <p>Discord sign-in is complete. You can close this tab and continue in the app.</p>
</main>
</body>
</html>"#;

#[derive(Default)]
struct OAuthState {
    cancel: Mutex<Option<Arc<AtomicBool>>>,
}

#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {}! You've been greeted from Rust!", name)
}

#[tauri::command]
fn start_oauth_callback(
    port: u16,
    state: tauri::State<'_, OAuthState>,
    app: tauri::AppHandle,
) -> Result<(), String> {
    let listener = bind_loopback(port)?;
    listener
        .set_nonblocking(true)
        .map_err(|error| format!("Could not configure the OAuth callback listener: {error}"))?;

    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut slot = state
            .cancel
            .lock()
            .map_err(|_| "Could not lock the OAuth callback state.".to_string())?;
        if let Some(previous) = slot.replace(cancel.clone()) {
            previous.store(true, Ordering::Relaxed);
        }
    }

    let handle = app.clone();
    std::thread::spawn(move || {
        let deadline = Instant::now() + OAUTH_CALLBACK_TIMEOUT;

        while !cancel.load(Ordering::Relaxed) && Instant::now() < deadline {
            match listener.accept() {
                Ok((mut stream, _)) => {
                    if let Some(query) = handle_oauth_connection(&mut stream) {
                        let _ = handle.emit(
                            "oauth-callback",
                            serde_json::json!({ "query": query }),
                        );
                        break;
                    }
                }
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(25));
                }
                Err(_) => break,
            }
        }
    });

    Ok(())
}

#[tauri::command]
fn cancel_oauth_callback(state: tauri::State<'_, OAuthState>) {
    if let Ok(mut slot) = state.cancel.lock() {
        if let Some(flag) = slot.take() {
            flag.store(true, Ordering::Relaxed);
        }
    }
}

fn bind_loopback(port: u16) -> Result<TcpListener, String> {
    let deadline = Instant::now() + Duration::from_millis(750);

    loop {
        match TcpListener::bind(("127.0.0.1", port)) {
            Ok(listener) => return Ok(listener),
            Err(error)
                if error.kind() == std::io::ErrorKind::AddrInUse
                    && Instant::now() < deadline =>
            {
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(error) => {
                return Err(format!(
                    "Could not listen on 127.0.0.1:{port} for the Discord callback: {error}"
                ));
            }
        }
    }
}

/// Reads one request. Returns the raw query string only for GET /callback;
/// every other request gets a small error response and is ignored.
fn handle_oauth_connection(stream: &mut TcpStream) -> Option<String> {
    let _ = stream.set_read_timeout(Some(Duration::from_millis(1000)));

    let mut buffer = [0u8; 8192];
    let read = stream.read(&mut buffer).unwrap_or(0);
    if read == 0 {
        return None;
    }

    let request = String::from_utf8_lossy(&buffer[..read]);
    let request_line = request.lines().next().unwrap_or("");
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let target = parts.next().unwrap_or("");

    if method != "GET" {
        write_response(
            stream,
            "405 Method Not Allowed",
            "text/plain; charset=utf-8",
            "Method not allowed",
        );
        return None;
    }

    let Some(rest) = target.strip_prefix("/callback") else {
        write_response(
            stream,
            "404 Not Found",
            "text/plain; charset=utf-8",
            "Not found",
        );
        return None;
    };

    if !(rest.is_empty() || rest.starts_with('?')) {
        write_response(
            stream,
            "404 Not Found",
            "text/plain; charset=utf-8",
            "Not found",
        );
        return None;
    }

    let query = rest.strip_prefix('?').unwrap_or("").to_owned();
    write_response(
        stream,
        "200 OK",
        "text/html; charset=utf-8",
        CALLBACK_HTML,
    );
    Some(query)
}

fn write_response(stream: &mut TcpStream, status: &str, content_type: &str, body: &str) {
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(response.as_bytes());
    let _ = stream.flush();
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(OAuthState::default())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            // Windows shows the executable icon in packages, but dev builds
            // and the title bar need the bundled icon applied explicitly.
            // `set_icon` only exists for desktop targets; Android uses the
            // launcher icon from the generated Gradle resources instead.
            #[cfg(desktop)]
            if let Some(icon) = app.default_window_icon() {
                for window in app.webview_windows().values() {
                    let _ = window.set_icon(icon.clone());
                }
            }
            // Mobile builds get their launcher icon from the Gradle resources,
            // so the app handle stays unused there.
            #[cfg(mobile)]
            let _ = app;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            greet,
            start_oauth_callback,
            cancel_oauth_callback
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
