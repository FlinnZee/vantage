//! Windows only: makes sure the backend cannot outlive the app.
//!
//! The sidecar is a PyInstaller onefile build, so the process we spawn is a
//! bootloader that starts the real interpreter as its own child. If the app
//! crashes or is killed from Task Manager, nothing would stop that pair. A job
//! object with KILL_ON_JOB_CLOSE fixes it: the only handle to the job lives in
//! this process, Windows closes it when we die, and everything in the job dies
//! with it, including processes the bootloader starts later.
//!
//! The app itself is deliberately not placed in the job. Browsers launched
//! through `shell.open` would inherit it and be killed when Vantage closes.

use std::ffi::c_void;
use std::{io, mem, ptr};

use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE};

/// Owned handle to a job that terminates its processes when the handle closes.
pub struct KillOnCloseJob(HANDLE);

// SAFETY: a job handle is a plain kernel handle; the Win32 calls made on it
// are thread-safe and the handle is only closed once, in Drop.
unsafe impl Send for KillOnCloseJob {}

impl KillOnCloseJob {
    /// Creates the job and moves the process `pid` into it.
    ///
    /// The process may already belong to another job (the shell plugin puts the
    /// sidecar in one so `kill()` reaches the whole tree, but that job does not
    /// kill on close); Windows 8 and later nest jobs, so this one becomes an
    /// additional, inner job.
    ///
    /// The shell plugin has already resumed the process by the time we get it.
    /// That is fine in practice: the bootloader spends its first moments
    /// unpacking the archive and only then starts the interpreter, which by then
    /// inherits this job. The backend's own parent-pid watch covers the rest.
    pub fn adopt(pid: u32) -> io::Result<Self> {
        // SAFETY: both pointer arguments may be null (default security, no name).
        let handle = unsafe { CreateJobObjectW(ptr::null(), ptr::null()) };
        if handle.is_null() {
            return Err(io::Error::last_os_error());
        }
        let job = Self(handle);
        job.set_kill_on_close()?;
        job.assign(pid)?;
        Ok(job)
    }

    fn set_kill_on_close(&self) -> io::Result<()> {
        // SAFETY: the struct is plain old data; all-zero is its documented default.
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { mem::zeroed() };
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;

        // SAFETY: `limits` outlives the call and the size matches the class.
        let ok = unsafe {
            SetInformationJobObject(
                self.0,
                JobObjectExtendedLimitInformation,
                ptr::from_ref(&limits).cast::<c_void>(),
                mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
        };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    fn assign(&self, pid: u32) -> io::Result<()> {
        // The shell plugin keeps its own handle to the child open, so the pid
        // cannot have been recycled for another process at this point.
        // SAFETY: plain Win32 call; a null result is handled below.
        let process = unsafe { OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid) };
        if process.is_null() {
            return Err(io::Error::last_os_error());
        }

        // SAFETY: both handles are valid for the duration of the call.
        let assigned = unsafe { AssignProcessToJobObject(self.0, process) } != 0;
        let result = if assigned {
            Ok(())
        } else {
            Err(io::Error::last_os_error())
        };

        // SAFETY: `process` was opened above and is not used afterwards.
        unsafe { CloseHandle(process) };
        result
    }
}

impl Drop for KillOnCloseJob {
    fn drop(&mut self) {
        // SAFETY: the handle came from CreateJobObjectW and is closed exactly once.
        unsafe { CloseHandle(self.0) };
    }
}
