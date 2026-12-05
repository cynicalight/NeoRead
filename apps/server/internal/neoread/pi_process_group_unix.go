//go:build !windows

package neoread

import (
	"os/exec"
	"syscall"
	"time"
)

// A Work worker leads its own process group. MCP servers and other children it
// starts join the group; Pi runs each Shell command in a group of its own, so
// a command's background processes outlive the worker as they do in a terminal.
type piProcessGroup struct{ id int }

func isolatePiProcess(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
}

func attachPiProcessGroup(cmd *exec.Cmd) (*piProcessGroup, error) {
	return &piProcessGroup{id: cmd.Process.Pid}, nil
}

// kill runs after the worker exited. Children get a moment to exit on SIGTERM.
func (g *piProcessGroup) kill() {
	if g == nil || syscall.Kill(-g.id, syscall.SIGTERM) != nil {
		return
	}
	for range 10 {
		time.Sleep(100 * time.Millisecond)
		if syscall.Kill(-g.id, 0) != nil {
			return
		}
	}
	_ = syscall.Kill(-g.id, syscall.SIGKILL)
}
