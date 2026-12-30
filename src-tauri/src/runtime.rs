//! Runs code blocks from a document in a throwaway Docker container, attached
//! to a pseudo-terminal that the frontend shows.
//!
//! The frontend only picks a language and supplies code and keystrokes. The
//! image, the limits and every Docker argument are fixed here, so nothing in a
//! document can loosen the sandbox.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use tauri::ipc::{Channel, Response};
use tauri::State;

/// Linux refuses a single environment variable over 128 KiB.
const MAX_CODE: usize = 100 * 1024;
/// Output sent to the window but not yet drawn. Past this the program waits, as
/// it would for any slow terminal, instead of filling the app's memory.
const MAX_IN_FLIGHT: usize = 512 * 1024;
/// How long a container may live, even if the app is gone.
const LIFETIME: &str = "3600";

struct Language {
    image: &'static str,
    /// Builds `image` when it is not a stock one.
    dockerfile: Option<&'static str>,
    run: &'static str,
    shell: &'static str,
    /// Has to leave the program in the terminal's foreground; the two images
    /// spell that differently.
    timeout: &'static [&'static str],
}

const PYTHON: Language = Language {
    image: "python:3.14-slim",
    dockerfile: None,
    run: r#"printf '%s\n' "$MDSMYTH_CODE" > main.py; unset MDSMYTH_CODE; python main.py"#,
    shell: "bash --noprofile --norc",
    timeout: &["timeout", "--foreground", "-s", "KILL", LIFETIME],
};

/// Go compiles its standard library on first use, which takes far longer than
/// most snippets. The image has that done already; each container links to the
/// result from its own scratch space.
const GO: Language = Language {
    image: "mdsmyth-go:1.27",
    dockerfile: Some(
        "FROM golang:1.27-alpine\nENV CGO_ENABLED=0 GOTOOLCHAIN=local\nRUN GOCACHE=/gocache go build std && chmod -R a+rX /gocache\n",
    ),
    run: r#"cp -rs /gocache /tmp/gocache; printf '%s\n' "$MDSMYTH_CODE" > main.go; unset MDSMYTH_CODE; go run main.go"#,
    shell: "sh",
    timeout: &["timeout", "-s", "KILL", LIFETIME],
};

fn language(name: &str) -> Result<&'static Language, String> {
    match name {
        "python" => Ok(&PYTHON),
        "go" => Ok(&GO),
        _ => Err(format!("Cannot run {name} code")),
    }
}

// ---------- Docker ----------

/// Apps opened from Finder do not get the shell's PATH, so look in the usual
/// places too. Docker's own folder is needed for its credential helpers.
fn search_path() -> std::ffi::OsString {
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|p| std::env::split_paths(&p).collect())
        .unwrap_or_default();
    dirs.extend(
        [
            "/usr/local/bin",
            "/opt/homebrew/bin",
            "/Applications/Docker.app/Contents/Resources/bin",
        ]
        .map(PathBuf::from),
    );
    if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
        dirs.extend([".docker/bin", ".orbstack/bin", ".rd/bin"].map(|d| home.join(d)));
    }
    std::env::join_paths(dirs).unwrap_or_default()
}

fn find_docker() -> Option<PathBuf> {
    std::env::split_paths(&search_path())
        .map(|dir| dir.join("docker"))
        .find(|path| path.is_file())
}

fn docker(path: &Path, args: &[&str]) -> Command {
    let mut command = Command::new(path);
    command
        .args(args)
        .env("PATH", search_path())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    command
}

fn succeeds(path: &Path, args: &[&str]) -> bool {
    docker(path, args).status().is_ok_and(|s| s.success())
}

/// "ready", or what stands in the way: "missing" (no Docker), "stopped" (not
/// running) or "download" (the language's image is not on this Mac yet).
#[tauri::command(async)]
pub fn runtime_status(language: String) -> Result<&'static str, String> {
    let language = self::language(&language)?;
    let Some(path) = find_docker() else {
        return Ok("missing");
    };
    if succeeds(&path, &["image", "inspect", language.image]) {
        Ok("ready")
    } else if succeeds(&path, &["version"]) {
        Ok("download")
    } else {
        Ok("stopped")
    }
}

/// What runs inside the container: the program, then a shell to look around in.
fn container_script(language: &Language) -> String {
    // The trap keeps Ctrl+C from ending this script along with the program.
    format!(
        "trap : INT QUIT; cd /work; {run}; code=$?; trap - INT QUIT; \
         printf '\\n\\033[2m[exit %s] Files are in /work. Type exit to close.\\033[0m\\n' \"$code\"; \
         exec {shell} -i",
        run = language.run,
        shell = language.shell,
    )
}

fn container_args(language: &Language, name: &str) -> Vec<String> {
    let mut args: Vec<String> = [
        "run", "--rm", "--interactive", "--tty", "--init", "--pull", "never",
        "--name", name,
        "--label", "com.eliyam.mdsmyth=terminal",
        // Nothing to reach: no network, none of the Mac's files, no privileges.
        "--network", "none",
        "--user", "65534:65534",
        "--cap-drop", "ALL",
        "--security-opt", "no-new-privileges",
        // Only scratch space in memory can be written, and it counts toward the limit.
        "--read-only",
        "--tmpfs", "/work:rw,exec,nosuid,nodev,size=128m,mode=1777",
        "--tmpfs", "/tmp:rw,exec,nosuid,nodev,size=512m,mode=1777",
        "--memory", "1g",
        "--memory-swap", "1g",
        "--cpus", "2",
        "--pids-limit", "256",
        "--log-driver", "none",
        "--workdir", "/work",
        "--env", "HOME=/work",
        "--env", "TERM=xterm-256color",
        "--env", "PS1=$ ",
        "--env", "PYTHONDONTWRITEBYTECODE=1",
        "--env", "GOCACHE=/tmp/gocache",
        "--env", "GOPATH=/tmp/go",
        // No value: Docker takes it from its own environment, set in `start`.
        "--env", "MDSMYTH_CODE",
        language.image,
    ]
    .map(String::from)
    .to_vec();
    args.extend(language.timeout.iter().map(|s| s.to_string()));
    args.extend(["sh".into(), "-c".into(), container_script(language)]);
    args
}

// ---------- Session ----------

#[derive(Default)]
struct Flow {
    in_flight: usize,
    closed: bool,
    /// The docker command is gone, and its process id may belong to another.
    ended: bool,
}

struct Session {
    id: u64,
    container: String,
    docker: PathBuf,
    master: Box<dyn MasterPty + Send>,
    /// Keystrokes go through a thread of their own: a program that never reads
    /// its input would otherwise block whoever is typing.
    input: std::sync::mpsc::Sender<Vec<u8>>,
    killer: Box<dyn ChildKiller + Send + Sync>,
    flow: Arc<(Mutex<Flow>, Condvar)>,
}

impl Session {
    /// Never waits for Docker, so it is safe to call while quitting.
    fn stop(mut self) {
        let (flow, changed) = &*self.flow;
        let mut state = flow.lock().unwrap();
        state.closed = true;
        changed.notify_all();
        if !state.ended {
            let _ = self.killer.kill();
        }
        drop(state);
        // Ending the docker command does not end the container.
        if let Ok(mut child) = docker(&self.docker, &["rm", "--force", &self.container]).spawn() {
            std::thread::spawn(move || child.wait());
        }
    }
}

static NEXT_ID: AtomicU64 = AtomicU64::new(1);

/// The one terminal. Starting another closes it.
#[derive(Default)]
pub struct Runtime(Mutex<Option<Session>>);

impl Runtime {
    pub fn stop(&self) {
        let session = self.0.lock().unwrap().take();
        if let Some(session) = session {
            session.stop();
        }
    }

    fn with<T>(&self, id: u64, f: impl FnOnce(&Session) -> T) -> Option<T> {
        let slot = self.0.lock().unwrap();
        slot.as_ref().filter(|s| s.id == id).map(f)
    }

    /// `output` gets the terminal's bytes, then one empty message at the end.
    fn start(
        &self,
        language: &Language,
        code: &str,
        (cols, rows): (u16, u16),
        output: impl Fn(Vec<u8>) -> bool + Send + 'static,
    ) -> Result<u64, String> {
        if code.len() > MAX_CODE {
            return Err("This code block is too long to run (the limit is 100 KB).".into());
        }
        if code.contains('\0') {
            return Err("This code block contains a character that cannot be run.".into());
        }
        let docker = find_docker().ok_or("Docker is not installed.")?;

        let mut slot = self.0.lock().unwrap();
        if let Some(other) = slot.take() {
            other.stop();
        }
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
        let container = format!("mdsmyth-{}-{}-{id}", std::process::id(), now.as_millis());

        // Fetch or build the image first when needed, with its progress on show.
        let prepare = match language.dockerfile {
            Some(_) => r#"printf %s "$MDSMYTH_DOCKERFILE" | "$MDSMYTH_DOCKER" build -t "$MDSMYTH_IMAGE" -"#,
            None => r#""$MDSMYTH_DOCKER" pull "$MDSMYTH_IMAGE""#,
        };
        let script = format!(
            r#""$MDSMYTH_DOCKER" image inspect "$MDSMYTH_IMAGE" >/dev/null 2>&1 || {{ {prepare} && printf '\n'; }} || exit 1; exec "$MDSMYTH_DOCKER" "$@""#
        );
        let mut command = CommandBuilder::new("/bin/sh");
        command.args(["-c", &script, "sh"]);
        command.args(container_args(language, &container));
        command.env("PATH", search_path());
        command.env("TERM", "xterm-256color");
        command.env("MDSMYTH_DOCKER", &docker);
        command.env("MDSMYTH_IMAGE", language.image);
        command.env("MDSMYTH_DOCKERFILE", language.dockerfile.unwrap_or(""));
        command.env("MDSMYTH_CODE", code);

        let pair = native_pty_system().openpty(size(cols, rows)).map_err(failed)?;
        let mut reader = pair.master.try_clone_reader().map_err(failed)?;
        let mut writer = pair.master.take_writer().map_err(failed)?;
        let mut child = pair.slave.spawn_command(command).map_err(failed)?;
        drop(pair.slave); // so that reading ends when the program does

        let (input, keys) = std::sync::mpsc::channel::<Vec<u8>>();
        std::thread::spawn(move || {
            for data in keys {
                if writer.write_all(&data).and_then(|_| writer.flush()).is_err() {
                    break;
                }
            }
        });

        let flow = Arc::new((Mutex::new(Flow::default()), Condvar::new()));
        let killer = child.clone_killer();
        let shared = flow.clone();
        std::thread::spawn(move || {
            let (flow, changed) = &*shared;
            let mut buffer = vec![0; 32 * 1024];
            while let Ok(n) = reader.read(&mut buffer) {
                if n == 0 {
                    break;
                }
                let mut state = flow.lock().unwrap();
                while state.in_flight >= MAX_IN_FLIGHT && !state.closed {
                    state = changed.wait(state).unwrap();
                }
                if state.closed {
                    break;
                }
                state.in_flight += n;
                drop(state);
                if !output(buffer[..n].to_vec()) {
                    break;
                }
            }
            drop(reader);
            // Reaped under the lock, so `stop` never signals an id that was freed.
            loop {
                let mut state = flow.lock().unwrap();
                if !matches!(child.try_wait(), Ok(None)) {
                    state.ended = true;
                    break;
                }
                drop(state);
                std::thread::sleep(Duration::from_millis(20));
            }
            output(Vec::new());
        });

        *slot = Some(Session { id, container, docker, master: pair.master, input, killer, flow });
        Ok(id)
    }

    fn drawn(&self, id: u64, bytes: usize) {
        self.with(id, |s| {
            let (flow, changed) = &*s.flow;
            let mut state = flow.lock().unwrap();
            state.in_flight = state.in_flight.saturating_sub(bytes);
            changed.notify_all();
        });
    }
}

fn failed(e: impl std::fmt::Display) -> String {
    format!("Could not start the terminal: {e}")
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize { cols: cols.clamp(2, 1000), rows: rows.clamp(1, 1000), pixel_width: 0, pixel_height: 0 }
}

// ---------- Commands ----------

#[tauri::command(async)]
pub fn terminal_run(
    runtime: State<Runtime>,
    language: String,
    code: String,
    cols: u16,
    rows: u16,
    output: Channel<Response>,
) -> Result<u64, String> {
    runtime.start(self::language(&language)?, &code, (cols, rows), move |bytes| {
        output.send(Response::new(bytes)).is_ok()
    })
}

#[tauri::command]
pub fn terminal_write(runtime: State<Runtime>, id: u64, data: String) {
    runtime.with(id, |s| s.input.send(data.into_bytes()));
}

/// The window has drawn this much output, so more may be sent.
#[tauri::command]
pub fn terminal_drawn(runtime: State<Runtime>, id: u64, bytes: usize) {
    runtime.drawn(id, bytes);
}

#[tauri::command]
pub fn terminal_resize(runtime: State<Runtime>, id: u64, cols: u16, rows: u16) {
    runtime.with(id, |s| s.master.resize(size(cols, rows)));
}

#[tauri::command(async)]
pub fn terminal_stop(runtime: State<Runtime>) {
    runtime.stop();
}

// ---------- Tests ----------

/// These need Docker running: `cargo test -- --ignored`
#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    struct Terminal {
        runtime: Runtime,
        id: u64,
        container: String,
        seen: Arc<Mutex<(Vec<u8>, bool)>>,
    }

    impl Terminal {
        fn run(language: &Language, code: &str) -> Self {
            let runtime = Runtime::default();
            let seen = Arc::new(Mutex::new((Vec::new(), false)));
            let sink = seen.clone();
            let id = runtime
                .start(language, code, (100, 30), move |bytes| {
                    let mut seen = sink.lock().unwrap();
                    seen.1 |= bytes.is_empty();
                    seen.0.extend(bytes);
                    true
                })
                .unwrap();
            let container = runtime.with(id, |s| s.container.clone()).unwrap();
            Self { runtime, id, container, seen }
        }

        fn text(&self) -> String {
            String::from_utf8_lossy(&self.seen.lock().unwrap().0).into_owned()
        }

        fn until(&self, what: &str, done: impl Fn() -> bool) {
            let start = Instant::now();
            while !done() {
                assert!(start.elapsed() < Duration::from_secs(20), "no {what} in:\n{}", self.text());
                std::thread::sleep(Duration::from_millis(30));
            }
        }

        fn expect(&self, text: &str) {
            self.until(text, || self.text().contains(text));
        }

        fn send(&self, keys: &str) {
            self.runtime.with(self.id, |s| s.input.send(keys.into())).unwrap().unwrap();
        }

        fn alive(&self) -> bool {
            succeeds(&find_docker().unwrap(), &["container", "inspect", &self.container])
        }
    }

    impl Drop for Terminal {
        fn drop(&mut self) {
            self.runtime.stop();
        }
    }

    #[test]
    #[ignore]
    fn python_reads_typed_input_then_leaves_a_shell() {
        let t = Terminal::run(&PYTHON, "name = input('Name? ')\nprint('Hello,', name.upper())");
        t.expect("Name? ");
        t.send("ada\r");
        t.expect("Hello, ADA");
        t.expect("[exit 0]");
        t.send("echo $((6 * 7)); stty size\r");
        t.expect("42");
        t.expect("30 100");
        t.send("exit\r");
        t.until("end", || t.seen.lock().unwrap().1);
        // From here on its process id must not be signalled.
        assert!(t.runtime.with(t.id, |s| s.flow.0.lock().unwrap().ended).unwrap());
        t.until("removal", || !t.alive());
    }

    #[test]
    #[ignore]
    fn go_runs_and_reports_failure() {
        let t = Terminal::run(
            &GO,
            "package main\n\nimport (\n\t\"fmt\"\n\t\"os\"\n)\n\nfunc main() {\n\tvar n int\n\tfmt.Print(\"N? \")\n\tfmt.Scan(&n)\n\tfmt.Println(\"twice\", n*2)\n\tos.Exit(3)\n}\n",
        );
        t.expect("N? ");
        t.send("21\r");
        t.expect("twice 42");
        t.expect("[exit 1]"); // `go run` reports any failure as 1
        t.expect("exit status 3");
    }

    #[test]
    #[ignore]
    fn ctrl_c_stops_the_program_not_the_terminal() {
        for (language, code) in [
            (&PYTHON, "print('up', flush=True)\nwhile True: pass"),
            (&GO, "package main\nfunc main() { println(\"up\"); for {} }"),
        ] {
            let t = Terminal::run(language, code);
            t.expect("up");
            t.send("\x03");
            t.expect("[exit ");
            t.send("echo still-$((1 + 1))\r");
            t.expect("still-2");
        }
    }

    #[test]
    #[ignore]
    fn sandbox_holds() {
        let t = Terminal::run(
            &PYTHON,
            r#"
import os, socket
def attempt(name, f):
    try: f(); print(name, "ALLOWED")
    except OSError as e: print(name, "denied")
attempt("network", lambda: socket.create_connection(("1.1.1.1", 443), 3))
attempt("dns", lambda: socket.getaddrinfo("example.com", 443))
attempt("root-fs", lambda: open("/etc/x", "w"))
attempt("host-files", lambda: os.listdir("/Users"))
attempt("docker", lambda: os.stat("/var/run/docker.sock"))
attempt("setuid", lambda: os.setuid(0))
print("uid", os.getuid(), "code" , "MDSMYTH_CODE" in os.environ)
caps = [l.split()[1] for l in open("/proc/self/status") if l.startswith("CapEff")]
print("caps", int(caps[0], 16), "mem", open("/sys/fs/cgroup/memory.max").read().strip())
"#,
        );
        t.expect("[exit 0]");
        let text = t.text();
        assert!(!text.contains("ALLOWED"), "{text}");
        assert_eq!(text.matches("denied").count(), 6, "{text}");
        assert!(text.contains("uid 65534 code False"), "{text}");
        assert!(text.contains("caps 0 mem 1073741824"), "{text}");
    }

    #[test]
    #[ignore]
    fn endless_output_waits_for_the_window() {
        let t = Terminal::run(&PYTHON, "while True: print('x' * 90)");
        let length = || t.seen.lock().unwrap().0.len();
        t.until("a full buffer", || length() >= MAX_IN_FLIGHT);
        std::thread::sleep(Duration::from_millis(500));
        let held = length();
        assert!(held < MAX_IN_FLIGHT + 64 * 1024);
        t.runtime.drawn(t.id, held);
        t.until("more output", || length() > held);
        // Closing works even while the output is held back.
        t.until("a full buffer again", || length() >= held + MAX_IN_FLIGHT);
        t.runtime.stop();
        t.until("end", || t.seen.lock().unwrap().1);
        t.until("removal", || !t.alive());
    }

    #[test]
    fn rejects_what_it_cannot_run() {
        let runtime = Runtime::default();
        assert!(language("bash").is_err());
        assert!(runtime.start(&PYTHON, &"x".repeat(MAX_CODE + 1), (80, 24), |_| true).is_err());
        assert!(runtime.start(&PYTHON, "a\0b", (80, 24), |_| true).is_err());
    }
}
