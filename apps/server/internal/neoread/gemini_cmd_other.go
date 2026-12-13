//go:build !windows

package neoread

import "os/exec"

func setGeminiRawCommandLine(*exec.Cmd, string) {}
