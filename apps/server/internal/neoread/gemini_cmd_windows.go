//go:build windows

package neoread

import (
	"os/exec"
	"syscall"
)

// cmd.exe parses its own command line, so the batch shim's line is passed
// verbatim instead of letting os/exec quote each argument for C programs.
func setGeminiRawCommandLine(cmd *exec.Cmd, line string) {
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.CmdLine = line
}
