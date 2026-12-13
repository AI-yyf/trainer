//! Native Windows AppContainer + Job Object sandbox launcher for Trainer.
//!
//! Spawns a child process inside a Windows AppContainer security token with
//! zero capabilities (no network, no loopback, no user libraries) and a
//! kill-on-close Win32 Job Object, granting explicit minimal NTFS ACLs only
//! to the requested read-write / read-only paths while applying explicit DENY
//! ACEs to protected paths (`Identity/`, `.trash/`, `.trainer-runtime/`).

use std::env;
use std::process::ExitCode;

#[derive(Debug, Default)]
struct CliArgs {
    probe: bool,
    mode: String,
    rw_paths: Vec<String>,
    ro_paths: Vec<String>,
    deny_paths: Vec<String>,
    cwd: Option<String>,
    command: Vec<String>,
}

fn parse_args() -> Result<CliArgs, String> {
    let mut out = CliArgs::default();
    let mut iter = env::args().skip(1);
    while let Some(arg) = iter.next() {
        match arg.as_str() {
            "--probe" => out.probe = true,
            "--mode" => out.mode = iter.next().ok_or("missing value for --mode")?,
            "--rw" => out.rw_paths.push(iter.next().ok_or("missing value for --rw")?),
            "--ro" => out.ro_paths.push(iter.next().ok_or("missing value for --ro")?),
            "--deny" => out.deny_paths.push(iter.next().ok_or("missing value for --deny")?),
            "--cwd" => out.cwd = Some(iter.next().ok_or("missing value for --cwd")?),
            "--" => {
                out.command.extend(iter);
                break;
            }
            other => return Err(format!("unknown argument: {other}")),
        }
    }
    Ok(out)
}

#[cfg(not(windows))]
fn main() -> ExitCode {
    match parse_args() {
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
mod win_impl {
    use super::CliArgs;
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::Foundation::{
        CloseHandle, LocalFree, ERROR_ALREADY_EXISTS, ERROR_SUCCESS, HANDLE, HLOCAL, HRESULT,
        INVALID_HANDLE_VALUE, S_OK,
    };
    use windows_sys::Win32::Security::Authorization::{
        GetNamedSecurityInfoW, SetEntriesInAclW, SetNamedSecurityInfoW, DENY_ACCESS,
        EXPLICIT_ACCESS_W, GRANT_ACCESS, NO_MULTIPLE_TRUSTEE, SE_FILE_OBJECT, TRUSTEE_IS_SID,
        TRUSTEE_IS_UNKNOWN, TRUSTEE_W,
    };
    use windows_sys::Win32::Security::{
        FreeSid, ACL, DACL_SECURITY_INFORMATION, PSID, PSECURITY_DESCRIPTOR,
        SECURITY_CAPABILITIES, SUB_CONTAINERS_AND_OBJECTS_INHERIT,
    };
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_ALL_ACCESS, FILE_GENERIC_EXECUTE, FILE_GENERIC_READ,
    };
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_ACTIVE_PROCESS, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows_sys::Win32::System::Threading::{
        CreateProcessW, DeleteProcThreadAttributeList, GetExitCodeProcess,
        InitializeProcThreadAttributeList, ResumeThread, UpdateProcThreadAttribute,
        WaitForSingleObject, CREATE_SUSPENDED, EXTENDED_STARTUPINFO_PRESENT, INFINITE,
        LPPROC_THREAD_ATTRIBUTE_LIST, PROCESS_INFORMATION,
        PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, STARTUPINFOEXW,
    };

    #[link(name = "userenv")]
    extern "system" {
        fn CreateAppContainerProfile(
            pszAppContainerName: *const u16,
            pszDisplayName: *const u16,
            pszDescription: *const u16,
            pCapabilities: *const core::ffi::c_void,
            dwCapabilityCount: u32,
            ppSidAppContainerSid: *mut PSID,
        ) -> HRESULT;

        fn DeriveAppContainerSidFromAppContainerName(
            pszAppContainerName: *const u16,
            ppsidAppContainerSid: *mut PSID,
        ) -> HRESULT;
    }

    const PROFILE_NAME: &str = "Trainer.KernelSandbox.v1";

    fn to_wide(s: &str) -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(Some(0)).collect()
    }

    fn quote_windows_arg(arg: &str) -> String {
        if !arg.is_empty() && !arg.chars().any(|c| c == ' ' || c == '\t' || c == '"') {
            return arg.to_string();
        }
        let mut out = String::from("\"");
        let mut backslashes = 0usize;
        for ch in arg.chars() {
            if ch == '\\' {
                backslashes += 1;
            } else if ch == '"' {
                out.push_str(&"\\".repeat(backslashes * 2 + 1));
                out.push('"');
                backslashes = 0;
            } else {
                out.push_str(&"\\".repeat(backslashes));
                out.push(ch);
                backslashes = 0;
            }
        }
        out.push_str(&"\\".repeat(backslashes * 2));
        out.push('"');
        out
    }

    fn ensure_appcontainer_sid() -> Result<PSID, String> {
        let name = to_wide(PROFILE_NAME);
        let display = to_wide("Trainer Study Sandbox");
        let desc = to_wide("Zero-network AppContainer sandbox for Trainer verification and study execution.");
        let mut sid: PSID = null_mut();
        let hr = unsafe {
            CreateAppContainerProfile(
                name.as_ptr(),
                display.as_ptr(),
                desc.as_ptr(),
                null(),
                0,
                &mut sid,
            )
        };
        const HR_ALREADY_EXISTS: i32 = (0x8007_0000u32 | ERROR_ALREADY_EXISTS) as i32;
        if hr == S_OK && !sid.is_null() {
            return Ok(sid);
        }
        if hr == HR_ALREADY_EXISTS {
            let hr_derive =
                unsafe { DeriveAppContainerSidFromAppContainerName(name.as_ptr(), &mut sid) };
            if hr_derive == S_OK && !sid.is_null() {
                return Ok(sid);
            }
            return Err(format!("DeriveAppContainerSidFromAppContainerName failed: 0x{:08x}", hr_derive as u32));
        }
        Err(format!("CreateAppContainerProfile failed: 0x{:08x}", hr as u32))
    }

    fn apply_path_ace(path: &str, sid: PSID, access_mask: u32, mode: i32) -> Result<(), String> {
        if !Path::new(path).exists() {
            return Ok(());
        }
        let mut wide = to_wide(path);
        let mut old_dacl: *mut ACL = null_mut();
        let mut sd: PSECURITY_DESCRIPTOR = null_mut();
        let status = unsafe {
            GetNamedSecurityInfoW(
                wide.as_ptr(),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION,
                null_mut(),
                null_mut(),
                &mut old_dacl,
                null_mut(),
                &mut sd,
            )
        };
        if status != ERROR_SUCCESS {
            return Err(format!("GetNamedSecurityInfoW({path}) failed: {status}"));
        }

        let ea = EXPLICIT_ACCESS_W {
            grfAccessPermissions: access_mask,
            grfAccessMode: mode,
            grfInheritance: SUB_CONTAINERS_AND_OBJECTS_INHERIT,
            Trustee: TRUSTEE_W {
                pMultipleTrustee: null_mut(),
                MultipleTrusteeOperation: NO_MULTIPLE_TRUSTEE,
                TrusteeForm: TRUSTEE_IS_SID,
                TrusteeType: TRUSTEE_IS_UNKNOWN,
                ptstrName: sid as *mut u16,
            },
        };

        let mut new_dacl: *mut ACL = null_mut();
        let set_status = unsafe { SetEntriesInAclW(1, &ea, old_dacl, &mut new_dacl) };
        if set_status != ERROR_SUCCESS {
            if !sd.is_null() {
                unsafe { LocalFree(sd as HLOCAL) };
            }
            return Err(format!("SetEntriesInAclW({path}) failed: {set_status}"));
        }

        let apply_status = unsafe {
            SetNamedSecurityInfoW(
                wide.as_mut_ptr(),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION,
                null_mut(),
                null_mut(),
                new_dacl,
                null_mut(),
            )
        };
        unsafe {
            if !new_dacl.is_null() {
                LocalFree(new_dacl as HLOCAL);
            }
            if !sd.is_null() {
                LocalFree(sd as HLOCAL);
            }
        }
        if apply_status != ERROR_SUCCESS {
            return Err(format!("SetNamedSecurityInfoW({path}) failed: {apply_status}"));
        }
        Ok(())
    }

    fn create_kill_on_close_job() -> Result<HANDLE, String> {
        let job = unsafe { CreateJobObjectW(null(), null()) };
        if job.is_null() || job == INVALID_HANDLE_VALUE {
            return Err("CreateJobObjectW failed".to_string());
        }
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { core::mem::zeroed() };
        info.BasicLimitInformation.LimitFlags =
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_ACTIVE_PROCESS;
        info.BasicLimitInformation.ActiveProcessLimit = 64;
        let ok = unsafe {
            SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const core::ffi::c_void,
                core::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
        };
        if ok == 0 {
            unsafe { CloseHandle(job) };
            return Err("SetInformationJobObject failed".to_string());
        }
        Ok(job)
    }

    pub fn run(args: CliArgs) -> Result<u8, String> {
        let sid = ensure_appcontainer_sid()?;
        if args.probe {
            unsafe { FreeSid(sid) };
            return Ok(0);
        }
        if args.command.is_empty() {
            unsafe { FreeSid(sid) };
            return Err("missing child command after `--`".to_string());
        }

        // Apply minimal ACLs: RO first, then RW, then explicit DENY (takes precedence in NTFS).
        for ro in &args.ro_paths {
            apply_path_ace(ro, sid, FILE_GENERIC_READ | FILE_GENERIC_EXECUTE, GRANT_ACCESS)?;
        }
        for rw in &args.rw_paths {
            apply_path_ace(rw, sid, FILE_ALL_ACCESS, GRANT_ACCESS)?;
        }
        for deny in &args.deny_paths {
            apply_path_ace(deny, sid, FILE_ALL_ACCESS, DENY_ACCESS)?;
        }

        let job = create_kill_on_close_job()?;

        let mut sec_caps = SECURITY_CAPABILITIES {
            AppContainerSid: sid,
            Capabilities: null_mut(),
            CapabilityCount: 0,
            Reserved: 0,
        };

        let mut attr_size: usize = 0;
        unsafe { InitializeProcThreadAttributeList(null_mut(), 1, 0, &mut attr_size) };
        let mut attr_buf = vec![0u8; attr_size];
        let attr_list = attr_buf.as_mut_ptr() as LPPROC_THREAD_ATTRIBUTE_LIST;
        if unsafe { InitializeProcThreadAttributeList(attr_list, 1, 0, &mut attr_size) } == 0 {
            unsafe {
                CloseHandle(job);
                FreeSid(sid);
            }
            return Err("InitializeProcThreadAttributeList failed".to_string());
        }

        let updated = unsafe {
            UpdateProcThreadAttribute(
                attr_list,
                0,
                PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES as usize,
                &mut sec_caps as *mut _ as *mut core::ffi::c_void,
                core::mem::size_of::<SECURITY_CAPABILITIES>(),
                null_mut(),
                null_mut(),
            )
        };
        if updated == 0 {
            unsafe {
                DeleteProcThreadAttributeList(attr_list);
                CloseHandle(job);
                FreeSid(sid);
            }
            return Err("UpdateProcThreadAttribute(SECURITY_CAPABILITIES) failed".to_string());
        }

        let mut si: STARTUPINFOEXW = unsafe { core::mem::zeroed() };
        si.StartupInfo.cb = core::mem::size_of::<STARTUPINFOEXW>() as u32;
        si.lpAttributeList = attr_list;

        let cmdline_str = args
            .command
            .iter()
            .map(|a| quote_windows_arg(a))
            .collect::<Vec<_>>()
            .join(" ");
        let mut cmdline = to_wide(&cmdline_str);
        let cwd_wide = args.cwd.as_deref().map(to_wide);
        let cwd_ptr = cwd_wide.as_ref().map_or(null(), |v| v.as_ptr());

        let mut pi: PROCESS_INFORMATION = unsafe { core::mem::zeroed() };
        let created = unsafe {
            CreateProcessW(
                null(),
                cmdline.as_mut_ptr(),
                null(),
                null(),
                1, // inherit stdio handles from Trainer sidecar
                EXTENDED_STARTUPINFO_PRESENT | CREATE_SUSPENDED,
                null(),
                cwd_ptr,
                &si.StartupInfo,
                &mut pi,
            )
        };

        unsafe { DeleteProcThreadAttributeList(attr_list) };

        if created == 0 {
            unsafe {
                CloseHandle(job);
                FreeSid(sid);
            }
            return Err(format!("CreateProcessW in AppContainer failed for mode={}", args.mode));
        }

        let assigned = unsafe { AssignProcessToJobObject(job, pi.hProcess) };
        if assigned == 0 {
            unsafe {
                CloseHandle(pi.hThread);
                CloseHandle(pi.hProcess);
                CloseHandle(job);
                FreeSid(sid);
            }
            return Err("AssignProcessToJobObject failed".to_string());
        }

        unsafe {
            ResumeThread(pi.hThread);
            WaitForSingleObject(pi.hProcess, INFINITE);
        }

        let mut exit_code: u32 = 1;
        unsafe {
            GetExitCodeProcess(pi.hProcess, &mut exit_code);
            CloseHandle(pi.hThread);
            CloseHandle(pi.hProcess);
            CloseHandle(job);
            FreeSid(sid);
        }

        Ok((exit_code & 0xff) as u8)
    }
}

#[cfg(windows)]
fn main() -> ExitCode {
    let args = match parse_args() {
        Ok(parsed) => parsed,
        Err(err) => {
            eprintln!("trainer-win-sandbox: {err}");
            return ExitCode::from(2);
        }
    };
    match win_impl::run(args) {
        Ok(code) => ExitCode::from(code),
        Err(err) => {
            eprintln!("trainer-win-sandbox: {err}");
            ExitCode::from(1)
        }
    }
}
