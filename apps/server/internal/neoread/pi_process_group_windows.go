//go:build windows

package neoread

import (
	"os/exec"
	"unsafe"

	"golang.org/x/sys/windows"
)

// A Work worker runs in a job object that kills every process still in it,
// including Shell commands and MCP servers, when the worker is cleaned up.
type piProcessGroup struct{ job windows.Handle }

func isolatePiProcess(*exec.Cmd) {}

func attachPiProcessGroup(cmd *exec.Cmd) (*piProcessGroup, error) {
	job, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return nil, err
	}
	info := windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION{
		BasicLimitInformation: windows.JOBOBJECT_BASIC_LIMIT_INFORMATION{LimitFlags: windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE},
	}
	_, err = windows.SetInformationJobObject(job, windows.JobObjectExtendedLimitInformation, uintptr(unsafe.Pointer(&info)), uint32(unsafe.Sizeof(info)))
	if err == nil {
		var process windows.Handle
		process, err = windows.OpenProcess(windows.PROCESS_SET_QUOTA|windows.PROCESS_TERMINATE, false, uint32(cmd.Process.Pid))
		if err == nil {
			err = windows.AssignProcessToJobObject(job, process)
			_ = windows.CloseHandle(process)
		}
	}
	if err != nil {
		_ = windows.CloseHandle(job)
		return nil, err
	}
	return &piProcessGroup{job: job}, nil
}

func (g *piProcessGroup) kill() {
	if g != nil {
		_ = windows.CloseHandle(g.job)
	}
}
