//! Windows AppContainer + Job Object implementation (`ephemeral-sid-v2`).
//!
//! Security guarantees:
//! - Fresh per-invocation ephemeral AppContainer profile SID (never shared across
//!   lanes or workspaces).
//! - Non-existent `--deny` directories whose parent exists are pre-created
//!   before `DENY_ACCESS` is applied so the sandboxed child cannot create them.
//! - RAII `AclGuard` revokes this ephemeral SID from every touched NTFS DACL via
//!   `REVOKE_ACCESS`, deletes the AppContainer profile, and frees the SID on
//!   every exit path (normal exit, spawn error, or console ctrl signal).

use crate::cli::{
    build_ephemeral_profile_name, build_windows_command_line, next_nonce, CliArgs,
    SANDBOX_PROTOCOL_MARKER,
};
use std::ffi::OsStr;
use std::fs;
use std::os::windows::ffi::OsStrExt;
use std::path::Path;
use std::ptr::{null, null_mut};
use std::sync::atomic::{AtomicBool, Ordering};
use windows_sys::core::HRESULT;
use windows_sys::Win32::Foundation::{
    CloseHandle, LocalFree, ERROR_SUCCESS, HANDLE, HLOCAL, INVALID_HANDLE_VALUE, S_OK,
};
use windows_sys::Win32::Security::Authorization::{
    GetNamedSecurityInfoW, SetEntriesInAclW, SetNamedSecurityInfoW, DENY_ACCESS,
    EXPLICIT_ACCESS_W, GRANT_ACCESS, NO_MULTIPLE_TRUSTEE, REVOKE_ACCESS, SE_FILE_OBJECT,
    TRUSTEE_IS_SID, TRUSTEE_IS_UNKNOWN, TRUSTEE_W,
};
use windows_sys::Win32::Security::{
    FreeSid, GetSecurityDescriptorControl, InitializeSecurityDescriptor, SetFileSecurityW,
    SetSecurityDescriptorControl, SetSecurityDescriptorDacl, ACL, DACL_SECURITY_INFORMATION, PSID,
    PSECURITY_DESCRIPTOR, SECURITY_CAPABILITIES, SECURITY_DESCRIPTOR, SECURITY_DESCRIPTOR_CONTROL,
    SE_DACL_PROTECTED, SUB_CONTAINERS_AND_OBJECTS_INHERIT,
};
use windows_sys::Win32::Storage::FileSystem::{
    FILE_ALL_ACCESS, FILE_GENERIC_EXECUTE, FILE_GENERIC_READ,
};
use windows_sys::Win32::System::Console::{
    GetStdHandle, SetConsoleCtrlHandler, STD_ERROR_HANDLE, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE,
};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_ACTIVE_PROCESS, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows_sys::Win32::System::Threading::{
    CreateMutexW, CreateProcessW, DeleteProcThreadAttributeList, GetCurrentProcessId,
    GetExitCodeProcess, InitializeProcThreadAttributeList, ReleaseMutex, ResumeThread,
    UpdateProcThreadAttribute, WaitForSingleObject, CREATE_NO_WINDOW, CREATE_SUSPENDED,
    EXTENDED_STARTUPINFO_PRESENT, LPPROC_THREAD_ATTRIBUTE_LIST, PROCESS_INFORMATION,
    PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, STARTF_USESTDHANDLES, STARTUPINFOEXW,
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

    fn DeleteAppContainerProfile(pszAppContainerName: *const u16) -> HRESULT;
}

static CANCEL_REQUESTED: AtomicBool = AtomicBool::new(false);

unsafe extern "system" fn ctrl_handler(_ctrl_type: u32) -> i32 {
    CANCEL_REQUESTED.store(true, Ordering::SeqCst);
    1
}

fn to_wide(s: &str) -> Vec<u16> {
    OsStr::new(s).encode_wide().chain(Some(0)).collect()
}

fn create_ephemeral_profile(profile_name: &str) -> Result<PSID, String> {
    let name = to_wide(profile_name);
    let display = to_wide("Trainer Ephemeral Sandbox");
    let desc = to_wide("Zero-network ephemeral AppContainer sandbox for Trainer.");
    let mut sid: PSID = null_mut();
    let hr = unsafe {
        CreateAppContainerProfile(name.as_ptr(), display.as_ptr(), desc.as_ptr(), null(), 0, &mut sid)
    };
    if hr != S_OK || sid.is_null() {
        return Err(format!("CreateAppContainerProfile({profile_name}) failed: 0x{:08x}", hr as u32));
    }
    Ok(sid)
}

fn delete_ephemeral_profile(profile_name: &str) {
    let name = to_wide(profile_name);
    unsafe {
        let _ = DeleteAppContainerProfile(name.as_ptr());
    }
}

struct DaclMutexGuard {
    handle: HANDLE,
    locked: bool,
}

impl DaclMutexGuard {
    fn acquire() -> Self {
        let name = to_wide("Local\\TrainerWinSandboxDaclLock");
        let handle = unsafe { CreateMutexW(null(), 0, name.as_ptr()) };
        if handle.is_null() || handle == INVALID_HANDLE_VALUE {
            return Self { handle: null_mut(), locked: false };
        }
        let rc = unsafe { WaitForSingleObject(handle, 15_000) };
        Self { handle, locked: rc == 0 || rc == 0x0000_0080 }
    }
}

impl Drop for DaclMutexGuard {
    fn drop(&mut self) {
        if !self.handle.is_null() {
            unsafe {
                if self.locked {
                    ReleaseMutex(self.handle);
                }
                CloseHandle(self.handle);
            }
        }
    }
}

fn apply_path_ace(path: &str, sid: PSID, access_mask: u32, mode: i32, inherit: bool) -> Result<(), String> {
    if !Path::new(path).exists() {
        return Ok(());
    }
    let _dacl_lock = DaclMutexGuard::acquire();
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
        grfInheritance: if inherit { SUB_CONTAINERS_AND_OBJECTS_INHERIT } else { 0 },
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

    if inherit {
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
        return Ok(());
    }

    let mut sec_desc: SECURITY_DESCRIPTOR = unsafe { core::mem::zeroed() };
    let sd_ptr = &mut sec_desc as *mut SECURITY_DESCRIPTOR as PSECURITY_DESCRIPTOR;
    let ok_init = unsafe { InitializeSecurityDescriptor(sd_ptr, 1) };
    let ok_dacl = if ok_init != 0 {
        unsafe { SetSecurityDescriptorDacl(sd_ptr, 1, new_dacl, 0) }
    } else {
        0
    };
    if ok_dacl != 0 && !sd.is_null() {
        let mut old_ctrl: SECURITY_DESCRIPTOR_CONTROL = 0;
        let mut rev: u32 = 0;
        if unsafe { GetSecurityDescriptorControl(sd, &mut old_ctrl, &mut rev) } != 0 {
            let mask: SECURITY_DESCRIPTOR_CONTROL = SE_DACL_PROTECTED | 0x0400;
            unsafe { SetSecurityDescriptorControl(sd_ptr, mask, old_ctrl & mask) };
        }
    }
    let ok_set = if ok_dacl != 0 {
        unsafe { SetFileSecurityW(wide.as_ptr(), DACL_SECURITY_INFORMATION, sd_ptr) }
    } else {
        0
    };
    let err = if ok_set == 0 {
        Some(std::io::Error::last_os_error())
    } else {
        None
    };
    unsafe {
        if !new_dacl.is_null() {
            LocalFree(new_dacl as HLOCAL);
        }
        if !sd.is_null() {
            LocalFree(sd as HLOCAL);
        }
    }
    if let Some(e) = err {
        return Err(format!("SetFileSecurityW({path}) failed: {e}"));
    }
    Ok(())
}

/// Pre-create missing protected `--deny` directories whose parent already exists
/// so an explicit NTFS DENY ACE blocks child creation or traversal.
fn precreate_deny_dir(path_str: &str) -> Result<bool, String> {
    let target = Path::new(path_str);
    if target.exists() {
        return Ok(false);
    }
    if let Some(parent) = target.parent() {
        if parent.exists() {
            fs::create_dir_all(target)
                .map_err(|err| format!("create_dir_all({path_str}) failed: {err}"))?;
            return Ok(true);
        }
    }
    Ok(false)
}

struct AclGuard {
    profile_name: String,
    sid: PSID,
    touched_paths: Vec<String>,
    touched_ancestors: Vec<String>,
    created_deny_dirs: Vec<String>,
}

impl AclGuard {
    fn grant_ro(&mut self, path: &str) -> Result<(), String> {
        if Path::new(path).exists() {
            apply_path_ace(path, self.sid, FILE_GENERIC_READ | FILE_GENERIC_EXECUTE, GRANT_ACCESS, true)?;
            self.touched_paths.push(path.to_string());
        }
        Ok(())
    }

    fn grant_rw(&mut self, path: &str) -> Result<(), String> {
        if Path::new(path).exists() {
            apply_path_ace(path, self.sid, FILE_ALL_ACCESS, GRANT_ACCESS, true)?;
            self.touched_paths.push(path.to_string());
        }
        Ok(())
    }

    fn deny_all(&mut self, path: &str) -> Result<(), String> {
        let created = precreate_deny_dir(path)?;
        if created {
            self.created_deny_dirs.push(path.to_string());
        }
        if Path::new(path).exists() {
            apply_path_ace(path, self.sid, FILE_ALL_ACCESS, DENY_ACCESS, true)?;
            self.touched_paths.push(path.to_string());
        }
        Ok(())
    }

    fn grant_ancestors_metadata(&mut self, leaf_path: &str, skip_lower: &[String], deny_lower: &[String]) {
        let mut current = Path::new(leaf_path).parent();
        while let Some(anc) = current {
            if anc.parent().is_none() {
                break;
            }
            let anc_str = anc.to_string_lossy();
            let key = anc_str.trim_end_matches(['\\', '/']).to_ascii_lowercase();
            let under_deny = deny_lower
                .iter()
                .any(|d| !d.is_empty() && (key == *d || key.starts_with(&format!("{d}\\"))));
            if !key.is_empty()
                && !under_deny
                && !skip_lower.iter().any(|s| s == &key)
                && !self.touched_ancestors.iter().any(|t| {
                    t.trim_end_matches(['\\', '/']).to_ascii_lowercase() == key
                })
                && !self.touched_paths.iter().any(|t| {
                    t.trim_end_matches(['\\', '/']).to_ascii_lowercase() == key
                })
                && anc.exists()
                && apply_path_ace(&anc_str, self.sid, FILE_GENERIC_EXECUTE, GRANT_ACCESS, false).is_ok()
            {
                self.touched_ancestors.push(anc_str.into_owned());
            }
            current = anc.parent();
        }
    }
}

impl Drop for AclGuard {
    fn drop(&mut self) {
        for anc in self.touched_ancestors.iter().rev() {
            let _ = apply_path_ace(anc, self.sid, FILE_ALL_ACCESS, REVOKE_ACCESS, false);
        }
        for path in self.touched_paths.iter().rev() {
            let _ = apply_path_ace(path, self.sid, FILE_ALL_ACCESS, REVOKE_ACCESS, true);
        }
        for dir in self.created_deny_dirs.iter().rev() {
            let _ = fs::remove_dir(dir);
        }
        delete_ephemeral_profile(&self.profile_name);
        if !self.sid.is_null() {
            unsafe { FreeSid(self.sid) };
            self.sid = null_mut();
        }
    }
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
    let pid = unsafe { GetCurrentProcessId() };
    let profile_name = build_ephemeral_profile_name(
        if args.probe { "probe" } else { &args.mode },
        args.scope.as_deref(),
        pid,
        next_nonce(),
    );
    let sid = create_ephemeral_profile(&profile_name)?;
    let mut guard = AclGuard {
        profile_name,
        sid,
        touched_paths: Vec::new(),
        touched_ancestors: Vec::new(),
        created_deny_dirs: Vec::new(),
    };
    if args.probe {
        println!("trainer-win-sandbox {SANDBOX_PROTOCOL_MARKER} ok");
        return Ok(0);
    }
    if args.command.is_empty() {
        return Err("missing child command after `--`".to_string());
    }
    unsafe { SetConsoleCtrlHandler(Some(ctrl_handler), 1) };

    for ro in &args.ro_paths {
        guard.grant_ro(ro)?;
    }
    for rw in &args.rw_paths {
        guard.grant_rw(rw)?;
    }
    for deny in &args.deny_paths {
        guard.deny_all(deny)?;
    }
    let deny_lower: Vec<String> = args
        .deny_paths
        .iter()
        .map(|p| p.trim_end_matches(['\\', '/']).to_ascii_lowercase())
        .collect();
    let skip_lower: Vec<String> = args
        .ro_paths
        .iter()
        .chain(args.rw_paths.iter())
        .chain(args.deny_paths.iter())
        .map(|p| p.trim_end_matches(['\\', '/']).to_ascii_lowercase())
        .collect();
    for ro in &args.ro_paths {
        guard.grant_ancestors_metadata(ro, &skip_lower, &deny_lower);
    }
    for rw in &args.rw_paths {
        guard.grant_ancestors_metadata(rw, &skip_lower, &deny_lower);
    }
    if let Some(cwd) = args.cwd.as_deref() {
        guard.grant_ancestors_metadata(cwd, &skip_lower, &deny_lower);
    }
    if let Some(cmd0) = args.command.first() {
        if Path::new(cmd0).is_absolute() {
            guard.grant_ancestors_metadata(cmd0, &skip_lower, &deny_lower);
        }
    }
    if let Some(path_os) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_os) {
            if dir.exists() {
                guard.grant_ancestors_metadata(&dir.to_string_lossy(), &skip_lower, &deny_lower);
            }
        }
    }

    let job = create_kill_on_close_job()?;
    let mut sec_caps = SECURITY_CAPABILITIES {
        AppContainerSid: guard.sid,
        Capabilities: null_mut(),
        CapabilityCount: 0,
        Reserved: 0,
    };

    let mut attr_size: usize = 0;
    unsafe { InitializeProcThreadAttributeList(null_mut(), 1, 0, &mut attr_size) };
    let mut attr_buf = vec![0u8; attr_size];
    let attr_list = attr_buf.as_mut_ptr() as LPPROC_THREAD_ATTRIBUTE_LIST;
    if unsafe { InitializeProcThreadAttributeList(attr_list, 1, 0, &mut attr_size) } == 0 {
        unsafe { CloseHandle(job) };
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
        }
        return Err("UpdateProcThreadAttribute(SECURITY_CAPABILITIES) failed".to_string());
    }

    let mut si: STARTUPINFOEXW = unsafe { core::mem::zeroed() };
    si.StartupInfo.cb = core::mem::size_of::<STARTUPINFOEXW>() as u32;
    si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    si.StartupInfo.hStdInput = unsafe { GetStdHandle(STD_INPUT_HANDLE) };
    si.StartupInfo.hStdOutput = unsafe { GetStdHandle(STD_OUTPUT_HANDLE) };
    si.StartupInfo.hStdError = unsafe { GetStdHandle(STD_ERROR_HANDLE) };
    si.lpAttributeList = attr_list;

    let cmdline_str = build_windows_command_line(&args.command);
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
            1,
            EXTENDED_STARTUPINFO_PRESENT | CREATE_SUSPENDED | CREATE_NO_WINDOW,
            null(),
            cwd_ptr,
            &si.StartupInfo,
            &mut pi,
        )
    };
    let spawn_err = if created == 0 { Some(std::io::Error::last_os_error()) } else { None };
    unsafe { DeleteProcThreadAttributeList(attr_list) };
    if created == 0 {
        unsafe { CloseHandle(job) };
        let detail = spawn_err.map_or_else(|| "unknown error".to_string(), |e| e.to_string());
        return Err(format!("CreateProcessW in AppContainer failed for mode={}: {detail}", args.mode));
    }
    if unsafe { AssignProcessToJobObject(job, pi.hProcess) } == 0 {
        unsafe {
            CloseHandle(pi.hThread);
            CloseHandle(pi.hProcess);
            CloseHandle(job);
        }
        return Err("AssignProcessToJobObject failed".to_string());
    }

    unsafe { ResumeThread(pi.hThread) };
    loop {
        let wait_rc = unsafe { WaitForSingleObject(pi.hProcess, 100) };
        if wait_rc != 0x0000_0102 {
            break;
        }
        if CANCEL_REQUESTED.load(Ordering::SeqCst) {
            unsafe { TerminateJobObject(job, 130) };
            let _ = unsafe { WaitForSingleObject(pi.hProcess, 1000) };
            break;
        }
    }

    let mut exit_code: u32 = 1;
    unsafe {
        GetExitCodeProcess(pi.hProcess, &mut exit_code);
        CloseHandle(pi.hThread);
        CloseHandle(pi.hProcess);
        CloseHandle(job);
    }
    Ok((exit_code & 0xff) as u8)
}
