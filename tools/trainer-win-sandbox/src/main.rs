//! Native Windows AppContainer + Job Object sandbox launcher (`ephemeral-sid-v2`).

mod cli;
#[cfg(windows)]
mod win_sandbox;

use std::process::ExitCode;

#[cfg(not(windows))]
fn main() -> ExitCode {
    match cli::parse_args() {
        Ok(args) if args.probe => {
            eprintln!("trainer-win-sandbox requires Windows AppContainer APIs.");
            ExitCode::from(2)
        }
        Ok(_) => {
            eprintln!("trainer-win-sandbox can only execute on Windows.");
            ExitCode::from(2)
        }
        Err(err) => {
            eprintln!("trainer-win-sandbox: {err}");
            ExitCode::from(2)
        }
    }
}

#[cfg(windows)]
fn main() -> ExitCode {
    let args = match cli::parse_args() {
        Ok(parsed) => parsed,
        Err(err) => {
            eprintln!("trainer-win-sandbox: {err}");
            return ExitCode::from(2);
        }
    };
    match win_sandbox::run(args) {
        Ok(code) => ExitCode::from(code),
        Err(err) => {
            eprintln!("trainer-win-sandbox: {err}");
            ExitCode::from(1)
        }
    }
}
