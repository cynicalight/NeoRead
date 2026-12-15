package workspaceshell

import (
	"context"
	"encoding/binary"
	"os"
	"os/exec"
	"runtime"

	"golang.org/x/sys/unix"
)

func sandboxCommand(ctx context.Context, workspace, _ string, command string) (*exec.Cmd, error) {
	const bwrap = "/usr/bin/bwrap"
	if err := unix.Access(bwrap, unix.X_OK); err != nil {
		return nil, errBubblewrap
	}
	// A network namespace alone doesn't isolate pathname Unix sockets. Block
	// socket creation too, including alternate ABIs and asynchronous creation.
	var arch uint32
	switch runtime.GOARCH {
	case "amd64":
		arch = unix.AUDIT_ARCH_X86_64
	case "arm64":
		arch = unix.AUDIT_ARCH_AARCH64
	default:
		return nil, ErrUnavailable
	}
	filter := []unix.SockFilter{
		{Code: unix.BPF_LD | unix.BPF_W | unix.BPF_ABS, K: 4},
		{Code: unix.BPF_JMP | unix.BPF_JEQ | unix.BPF_K, K: arch, Jf: 4},
		{Code: unix.BPF_LD | unix.BPF_W | unix.BPF_ABS},
		{Code: unix.BPF_JMP | unix.BPF_JGE | unix.BPF_K, K: 0x40000000, Jt: 2},
		{Code: unix.BPF_JMP | unix.BPF_JEQ | unix.BPF_K, K: unix.SYS_SOCKET, Jt: 1},
		{Code: unix.BPF_JMP | unix.BPF_JEQ | unix.BPF_K, K: unix.SYS_IO_URING_SETUP, Jf: 1},
		{Code: unix.BPF_RET | unix.BPF_K, K: unix.SECCOMP_RET_ERRNO | uint32(unix.EPERM)},
		{Code: unix.BPF_RET | unix.BPF_K, K: unix.SECCOMP_RET_ALLOW},
	}
	r, w, err := os.Pipe()
	if err != nil {
		return nil, ErrUnavailable
	}
	err = binary.Write(w, binary.NativeEndian, filter)
	w.Close()
	if err != nil {
		r.Close()
		return nil, ErrUnavailable
	}
	cmd := exec.CommandContext(ctx, bwrap, "--unshare-all", "--unshare-user", "--disable-userns", "--die-with-parent", "--new-session", "--cap-drop", "ALL",
		"--ro-bind", "/usr/bin", "/usr/bin", "--ro-bind", "/usr/lib", "/usr/lib", "--ro-bind-try", "/usr/lib64", "/usr/lib64",
		"--symlink", "usr/bin", "/bin", "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64",
		"--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp", "--bind", ".", "/work", "--chdir", "/work",
		"--remount-ro", "/", "--seccomp", "3", "--", "/bin/bash", "--noprofile", "--norc", "-c", shellScript, "bash")
	// Bubblewrap resolves the bind source against its initial working
	// directory. Neither the workspace nor the script is a launcher argument.
	cmd.Dir = workspace
	cmd.Stdin = shellInput(command)
	cmd.Env = []string{"PATH=/usr/bin:/bin", "HOME=/tmp", "TMPDIR=/tmp", "LANG=C.UTF-8", "PYTHONNOUSERSITE=1"}
	cmd.ExtraFiles = []*os.File{r}
	return cmd, nil
}
