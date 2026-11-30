package neoread

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
)

func findAntigravityCLI() (string, error) {
	name := "agy"
	if runtime.GOOS == "windows" {
		name = "agy.exe"
	}
	executable, err := exec.LookPath(name)
	if err == nil {
		return executable, nil
	}

	// Desktop launches may not inherit the terminal's PATH.
	var directory string
	if runtime.GOOS == "windows" {
		if local := os.Getenv("LOCALAPPDATA"); filepath.IsAbs(local) {
			directory = filepath.Join(local, "agy", "bin")
		}
	} else if home, homeErr := os.UserHomeDir(); homeErr == nil && filepath.IsAbs(home) {
		directory = filepath.Join(home, ".local", "bin")
	}
	if directory == "" {
		return "", err
	}
	return exec.LookPath(filepath.Join(directory, name))
}
