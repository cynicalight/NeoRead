package workspaceshell

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"syscall"
	"time"
	"unicode/utf16"
	"unsafe"

	"golang.org/x/sys/windows"
)

var errContainer = errors.New("无法启动 Windows 低权限 AppContainer、PowerShell 或进程作业；仍可使用受限文件工具")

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
	if err := grantTemporaryTree(tmp, p.sid, false); err != nil {
		return nil, errors.Join(err, p.close())
	}
	return p, nil
}

func grantTemporaryTree(tmp string, sid *windows.SID, writable bool) error {
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return fmt.Errorf("token user: %w", err)
	}
	// No DELETE on the root or DELETE_CHILD on its parent. Only a writable
	// tree grants modify rights on descendants. Never change the user's ACL.
	packageID := sid.String()
	grant := "(A;OICI;0x1200a9;;;" + packageID + ")"
	if writable {
		grant = "(A;;0x1201bf;;;" + packageID + ")(A;OICIIO;0x1301bf;;;" + packageID + ")"
	}
	sd, err := windows.SecurityDescriptorFromString("D:P(A;OICI;FA;;;" + user.User.Sid.String() + ")" + grant + "S:(ML;OICI;NW;;;LW)")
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

func (policy Policy) execute(ctx context.Context, root *os.Root, workspace, tmp, command string, output *capture) (code int, err error) {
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
	if os.Mkdir(dir, 0700) != nil || grantTemporaryTree(dir, profile.sid, policy.WorkspaceWrite) != nil {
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
	code, err = policy.runContainer(ctx, profile.sid, dir, tmp, command, output)
	if err != nil {
		return -1, errContainer
	}
	if !policy.WorkspaceWrite {
		return code, nil
	}
	if !sameRoot(root, workspace) || !sameRoot(stage, dir) {
		return -1, ErrWorkspace
	}
	return code, publish(ctx, root, stage, before)
}

func powerShell(system string) string {
	if base, err := windows.KnownFolderPath(windows.FOLDERID_ProgramFiles, 0); err == nil {
		path := filepath.Join(base, "PowerShell", "7", "pwsh.exe")
		if info, err := os.Stat(path); err == nil && info.Mode().IsRegular() {
			return path
		}
	}
	return filepath.Join(system, "WindowsPowerShell", "v1.0", "powershell.exe")
}

// -EncodedCommand accepts UTF-16LE. Configure PowerShell streams and the
// console code page used by cmd builtins without forcing external pipes to /u.
func powershellCommand(command string) string {
	const preamble = `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$OutputEncoding = [Console]::OutputEncoding
Remove-Item Alias:curl -ErrorAction SilentlyContinue
`
	script := preamble + command + "\nif ($null -ne $LASTEXITCODE) { exit $LASTEXITCODE }\n"
	units := utf16.Encode([]rune(script))
	data := make([]byte, len(units)*2)
	for i, unit := range units {
		binary.LittleEndian.PutUint16(data[i*2:], unit)
	}
	return base64.StdEncoding.EncodeToString(data)
}

func (policy Policy) runContainer(ctx context.Context, sid *windows.SID, dir, tmp, command string, output *capture) (int, error) {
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
	shell := powerShell(system)
	home := filepath.Join(tmp, "home")
	if err := os.Mkdir(home, 0700); err != nil {
		return -1, err
	}
	if err := grantTemporaryTree(home, sid, true); err != nil {
		return -1, err
	}
	env := []string{
		"COMSPEC=" + filepath.Join(system, "cmd.exe"), "HOME=" + home, "LOCALAPPDATA=" + localAppData,
		"PATH=" + system + ";" + filepath.Dir(shell), "PATHEXT=.COM;.EXE;.BAT;.CMD",
		"POWERSHELL_TELEMETRY_OPTOUT=1", "POWERSHELL_UPDATECHECK=Off", "SYSTEMROOT=" + win,
		"TEMP=" + home, "TMP=" + home, "USERPROFILE=" + home, "WINDIR=" + win,
	}
	env = append(env, policy.proxies...)
	slices.Sort(env)
	block := utf16.Encode([]rune(strings.Join(env, "\x00") + "\x00\x00"))
	exe, _ := windows.UTF16PtrFromString(shell)
	cwd, _ := windows.UTF16PtrFromString(dir)
	line, err := windows.UTF16PtrFromString(windows.ComposeCommandLine([]string{shell, "-NoLogo", "-NoProfile", "-NonInteractive", "-OutputFormat", "Text", "-EncodedCommand", powershellCommand(command)}))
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
	output.decodeWindows(windows.GetACP())
	return int(code), nil
}

// PowerShell registers its ETW provider while initializing the policy engine.
// Use the OS instrumentation capability, never change provider ACLs or disable
// logging. DeriveCapabilitySidsFromName allocates both arrays and every SID.
func instrumentationSID() (*windows.SID, error) {
	derive := windows.NewLazySystemDLL("kernelbase.dll").NewProc("DeriveCapabilitySidsFromName")
	if err := derive.Find(); err != nil {
		return nil, err
	}
	name, _ := windows.UTF16PtrFromString("lpacInstrumentation")
	var groups, capabilities **windows.SID
	var groupCount, count uint32
	ok, _, err := derive.Call(uintptr(unsafe.Pointer(name)),
		uintptr(unsafe.Pointer(&groups)), uintptr(unsafe.Pointer(&groupCount)),
		uintptr(unsafe.Pointer(&capabilities)), uintptr(unsafe.Pointer(&count)))
	if ok == 0 {
		return nil, err
	}
	free := func(array **windows.SID, n uint32) {
		for _, item := range unsafe.Slice(array, n) {
			_, _ = windows.LocalFree(windows.Handle(unsafe.Pointer(item)))
		}
		_, _ = windows.LocalFree(windows.Handle(unsafe.Pointer(array)))
	}
	defer free(groups, groupCount)
	defer free(capabilities, count)
	if count != 1 || *capabilities == nil || !(*capabilities).IsValid() {
		return nil, errContainer
	}
	return (*capabilities).Copy()
}

func startContainer(sid *windows.SID, job windows.Handle, in, out *os.File, exe, line, env, cwd *uint16) (windows.Handle, error) {
	// Retain LPAC: no ALL APPLICATION PACKAGES, registryRead, COM, server,
	// private network, shared credential or user file capabilities.
	internet, err := windows.CreateWellKnownSid(windows.WinCapabilityInternetClientSid)
	if err != nil {
		return 0, fmt.Errorf("internetClient: %w", err)
	}
	instrumentation, err := instrumentationSID()
	if err != nil {
		return 0, fmt.Errorf("lpacInstrumentation: %w", err)
	}
	grants := [...]windows.SIDAndAttributes{
		{Sid: internet, Attributes: windows.SE_GROUP_ENABLED},
		{Sid: instrumentation, Attributes: windows.SE_GROUP_ENABLED},
	}
	const securityCapabilities = 0x20009
	const allApplicationPackagesPolicy = 0x2000f
	const jobList = 0x2000d
	caps := struct {
		Sid             *windows.SID
		Capabilities    *windows.SIDAndAttributes
		Count, Reserved uint32
	}{Sid: sid, Capabilities: &grants[0], Count: uint32(len(grants))}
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
