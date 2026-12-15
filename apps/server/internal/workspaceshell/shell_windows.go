package workspaceshell

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"
	"unicode/utf16"
	"unsafe"

	"golang.org/x/sys/windows"
)

var errContainer = errors.New("无法创建离线 Windows 低权限 AppContainer 或进程作业；仍可使用工作区文件工具")

var (
	userenv       = windows.NewLazySystemDLL("userenv.dll")
	createProfile = userenv.NewProc("CreateAppContainerProfile")
	deleteProfile = userenv.NewProc("DeleteAppContainerProfile")
)

type containerProfile struct {
	name *uint16
	sid  *windows.SID
}

func (p *containerProfile) close() error {
	defer windows.FreeSid(p.sid)
	hr, _, _ := deleteProfile.Call(uintptr(unsafe.Pointer(p.name)))
	if hr != 0 {
		return fmt.Errorf("delete AppContainer profile: HRESULT %#x", hr)
	}
	return nil
}

// A derived SID alone doesn't register the AppContainer used by CreateProcess.
// The profile is per invocation, not an OS account; never reuse an existing SID.
func prepareContainer(tmp string) (*containerProfile, error) {
	if createProfile.Find() != nil || deleteProfile.Find() != nil {
		return nil, errContainer
	}
	name, _ := windows.UTF16PtrFromString("NeoRead.Shell." + rand.Text())
	p := &containerProfile{name: name}
	hr, _, _ := createProfile.Call(uintptr(unsafe.Pointer(name)), uintptr(unsafe.Pointer(name)),
		uintptr(unsafe.Pointer(name)), 0, 0, uintptr(unsafe.Pointer(&p.sid)))
	if hr != 0 {
		return nil, fmt.Errorf("create AppContainer profile: HRESULT %#x", hr)
	}
	if err := grantTemporaryTree(tmp, p.sid); err != nil {
		return nil, errors.Join(err, p.close())
	}
	return p, nil
}

func grantTemporaryTree(tmp string, sid *windows.SID) error {
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return fmt.Errorf("token user: %w", err)
	}
	sd, err := windows.SecurityDescriptorFromString("D:P(A;OICI;FA;;;" + user.User.Sid.String() + ")(A;OICI;0x1301bf;;;" + sid.String() + ")S:(ML;OICI;NW;;;LW)")
	if err != nil {
		return fmt.Errorf("temporary directory security descriptor: %w", err)
	}
	dacl, _, err := sd.DACL()
	if err != nil {
		return fmt.Errorf("temporary directory DACL: %w", err)
	}
	sacl, _, err := sd.SACL()
	if err != nil {
		return fmt.Errorf("temporary directory SACL: %w", err)
	}
	if err := windows.SetNamedSecurityInfo(tmp, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION|windows.PROTECTED_DACL_SECURITY_INFORMATION|windows.LABEL_SECURITY_INFORMATION, nil, nil, dacl, sacl); err != nil {
		return fmt.Errorf("apply temporary directory permissions: %w", err)
	}
	return nil
}

func execute(ctx context.Context, root *os.Root, workspace, tmp, command string, output *capture) (code int, err error) {
	profile, err := prepareContainer(tmp)
	if err != nil {
		return -1, errContainer
	}
	defer func() {
		if profile.close() != nil {
			code, err = -1, errors.New("无法清理临时 AppContainer，请检查系统权限")
		}
	}()
	dir := filepath.Join(tmp, "work")
	if os.Mkdir(dir, 0700) != nil {
		return -1, errContainer
	}
	stage, err := os.OpenRoot(dir)
	if err != nil {
		return -1, errContainer
	}
	defer stage.Close()
	before, err := snapshot(ctx, root, stage)
	if err != nil {
		return -1, err
	}
	code, err = runContainer(ctx, profile.sid, dir, tmp, command, output)
	if err != nil {
		return -1, errContainer
	}
	if !sameRoot(root, workspace) || !sameRoot(stage, dir) {
		return -1, ErrWorkspace
	}
	return code, publish(ctx, root, stage, before)
}

func runContainer(ctx context.Context, sid *windows.SID, dir, tmp, command string, output *capture) (int, error) {
	system, err := windows.GetSystemDirectory()
	if err != nil {
		return -1, err
	}
	win, err := windows.GetWindowsDirectory()
	if err != nil {
		return -1, err
	}
	// CreateProcessW needs the LocalAppData base in an explicit environment
	// block to redirect LOCALAPPDATA and TEMP/TMP into this profile's AC
	// folder. Resolve it via the OS, not the caller's environment or settings.
	localAppData, err := windows.KnownFolderPath(windows.FOLDERID_LocalAppData, 0)
	if err != nil {
		return -1, fmt.Errorf("resolve LocalAppData: %w", err)
	}
	job, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return -1, err
	}
	defer windows.CloseHandle(job)
	var limits windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION
	limits.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | windows.JOB_OBJECT_LIMIT_ACTIVE_PROCESS
	limits.BasicLimitInformation.ActiveProcessLimit = 64
	if _, err := windows.SetInformationJobObject(job, windows.JobObjectExtendedLimitInformation, uintptr(unsafe.Pointer(&limits)), uint32(unsafe.Sizeof(limits))); err != nil {
		return -1, err
	}
	r, w, err := os.Pipe()
	if err != nil {
		return -1, err
	}
	defer r.Close()
	defer w.Close()
	null, err := os.Open(os.DevNull)
	if err != nil {
		return -1, err
	}
	defer null.Close()
	shell := filepath.Join(system, "cmd.exe")
	env := []string{
		"ComSpec=" + shell, "HOME=" + tmp, "LOCALAPPDATA=" + localAppData,
		"PATH=" + system, "PATHEXT=.COM;.EXE;.BAT;.CMD", "SystemRoot=" + win,
		"TEMP=" + tmp, "TMP=" + tmp, "USERPROFILE=" + tmp, "windir=" + win,
	}
	block := utf16.Encode([]rune(strings.Join(env, "\x00") + "\x00\x00"))
	exe, _ := windows.UTF16PtrFromString(shell)
	cwd, _ := windows.UTF16PtrFromString(dir)
	line, err := windows.UTF16PtrFromString(`cmd.exe /d /s /c "` + command + `"`)
	if err != nil || ctx.Err() != nil {
		return -1, errContainer
	}
	proc, err := startContainer(sid, job, null, w, exe, line, &block[0], cwd)
	if err != nil {
		return -1, err
	}
	defer windows.CloseHandle(proc)
	w.Close()
	done := make(chan error, 1)
	go func() {
		_, err := io.Copy(output, r)
		done <- err
	}()
	for {
		status, waitErr := windows.WaitForSingleObject(proc, 50)
		if waitErr != nil {
			_ = windows.TerminateJobObject(job, 1)
			return -1, fmt.Errorf("wait for job leader: %w", waitErr)
		}
		if ctx.Err() != nil || status == windows.WAIT_OBJECT_0 {
			break
		}
	}
	var code uint32
	exitErr := windows.GetExitCodeProcess(proc, &code)
	if err := windows.TerminateJobObject(job, 1); err != nil {
		return -1, fmt.Errorf("terminate job: %w", err)
	}
	if exitErr != nil {
		return -1, fmt.Errorf("job leader exit status: %w", exitErr)
	}
	// TerminateJobObject is asynchronous. No staging reads until all members
	// are gone (a background process may have closed stdout already).
	for deadline := time.Now().Add(3 * time.Second); ; {
		var accounting struct {
			Times                             [4]int64
			Faults, Total, Active, Terminated uint32
		}
		if err := windows.QueryInformationJobObject(job, windows.JobObjectBasicAccountingInformation, uintptr(unsafe.Pointer(&accounting)), uint32(unsafe.Sizeof(accounting)), nil); err != nil {
			return -1, fmt.Errorf("job accounting: %w", err)
		}
		if time.Now().After(deadline) {
			return -1, errors.New("job did not drain")
		}
		if accounting.Active == 0 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if err := <-done; err != nil {
		return -1, fmt.Errorf("read process output: %w", err)
	}
	if ctx.Err() != nil {
		return -1, ctx.Err()
	}
	if code >= 0xc0000000 {
		return -1, fmt.Errorf("job leader failed: NTSTATUS %#x", code)
	}
	return int(code), nil
}

func startContainer(sid *windows.SID, job windows.Handle, in, out *os.File, exe, line, env, cwd *uint16) (windows.Handle, error) {
	// LPAC opts out of the broad ALL APPLICATION PACKAGES grants. No
	// internet, private-network, file or broker capabilities are requested.
	const securityCapabilities = 0x20009
	const allApplicationPackagesPolicy = 0x2000f
	const jobList = 0x2000d
	caps := struct {
		Sid             *windows.SID
		Capabilities    *windows.SIDAndAttributes
		Count, Reserved uint32
	}{Sid: sid}
	optOut := uint32(1)
	attrs, err := windows.NewProcThreadAttributeList(4)
	if err != nil {
		return 0, err
	}
	defer attrs.Delete()
	if err := attrs.Update(securityCapabilities, unsafe.Pointer(&caps), unsafe.Sizeof(caps)); err != nil {
		return 0, fmt.Errorf("security capabilities: %w", err)
	}
	if err := attrs.Update(allApplicationPackagesPolicy, unsafe.Pointer(&optOut), unsafe.Sizeof(optOut)); err != nil {
		return 0, fmt.Errorf("LPAC policy: %w", err)
	}
	if err := attrs.Update(jobList, unsafe.Pointer(&job), unsafe.Sizeof(job)); err != nil {
		return 0, fmt.Errorf("job list: %w", err)
	}
	// Never expose other server handles, or leave inheritable handles around
	// while a different Go child process is being created.
	syscall.ForkLock.Lock()
	defer syscall.ForkLock.Unlock()
	var handles [2]windows.Handle
	for i, f := range []*os.File{in, out} {
		if err := windows.DuplicateHandle(windows.CurrentProcess(), windows.Handle(f.Fd()), windows.CurrentProcess(), &handles[i], 0, true, windows.DUPLICATE_SAME_ACCESS); err != nil {
			return 0, err
		}
		defer windows.CloseHandle(handles[i])
	}
	if err := attrs.Update(windows.PROC_THREAD_ATTRIBUTE_HANDLE_LIST, unsafe.Pointer(&handles[0]), unsafe.Sizeof(handles)); err != nil {
		return 0, err
	}
	var si windows.StartupInfoEx
	si.Cb = uint32(unsafe.Sizeof(si))
	si.ProcThreadAttributeList = attrs.List()
	si.Flags = windows.STARTF_USESTDHANDLES
	si.StdInput, si.StdOutput, si.StdErr = handles[0], handles[1], handles[1]
	var pi windows.ProcessInformation
	flags := uint32(windows.EXTENDED_STARTUPINFO_PRESENT | windows.CREATE_UNICODE_ENVIRONMENT | windows.CREATE_NO_WINDOW | windows.CREATE_SUSPENDED)
	err = windows.CreateProcess(exe, line, nil, nil, true, flags, env, cwd, &si.StartupInfo, &pi)
	runtime.KeepAlive(attrs)
	if err != nil {
		return 0, fmt.Errorf("create LPAC process: %w", err)
	}
	defer windows.CloseHandle(pi.Thread)
	var token windows.Token
	var value, size uint32
	const tokenIsAppContainer = 29
	if err = windows.OpenProcessToken(pi.Process, windows.TOKEN_QUERY, &token); err == nil {
		defer token.Close()
		err = windows.GetTokenInformation(token, tokenIsAppContainer, (*byte)(unsafe.Pointer(&value)), 4, &size)
		if err == nil && value != 1 {
			err = errors.New("missing AppContainer token")
		}
		if err == nil {
			if _, err = windows.ResumeThread(pi.Thread); err == nil {
				return pi.Process, nil
			}
		}
	}
	_ = windows.TerminateProcess(pi.Process, 1)
	windows.CloseHandle(pi.Process)
	return 0, fmt.Errorf("validate or resume LPAC process: %w", err)
}
