//go:build darwin || linux

package workspaceshell

import (
	"context"
	"errors"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"syscall"
)

var errBubblewrap = errors.New("离线命令需要系统 bubblewrap 和允许其创建隔离命名空间的系统策略（包括 AppArmor）；仍可使用工作区文件工具")

// OpenRegular checks the opened inode, not just a name inspected before open.
func OpenRegular(root *os.Root, name string) (*os.File, error) {
	f, err := root.OpenFile(name, os.O_RDONLY|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, ErrWorkspace
	}
	base, err := root.Stat(".")
	info, statErr := f.Stat()
	if err != nil || statErr != nil || !info.Mode().IsRegular() || !safeEntry(base, info) {
		f.Close()
		return nil, ErrWorkspace
	}
	return f, nil
}

func safeEntry(base, info fs.FileInfo) bool {
	stat := info.Sys().(*syscall.Stat_t)
	return stat.Dev == base.Sys().(*syscall.Stat_t).Dev &&
		(info.IsDir() || info.Mode()&os.ModeSymlink != 0 || info.Mode().IsRegular() && stat.Nlink == 1)
}

// Only the confined Bash reads the script. Require the complete NUL-framed
// input before signalling readiness, and leave EOF on stdin for the command.
const shellScript = `IFS= read -r -d '' script || exit 1; printf '\001'; eval -- "$script"`

func shellInput(command string) io.Reader {
	return strings.NewReader(command + "\x00")
}

func (policy Policy) execute(ctx context.Context, root *os.Root, workspace, tmp, command string, output *capture) (int, error) {
	base, err := root.Stat(".")
	if err != nil {
		return -1, ErrWorkspace
	}
	// A pre-existing hard link is indistinguishable from an ordinary file
	// to path-based OS policies. Never give such an inode to the shell.
	err = walk(ctx, root, func(_ string, info fs.FileInfo) error {
		if !safeEntry(base, info) {
			return ErrWorkspace
		}
		return nil
	})
	if err != nil || !sameRoot(root, workspace) {
		return -1, ErrWorkspace
	}
	cmd, err := policy.sandboxCommand(ctx, workspace, tmp, command)
	if err != nil {
		return -1, err
	}
	for _, f := range cmd.ExtraFiles {
		defer f.Close()
	}
	cmd.Env = append(cmd.Env, policy.proxies...)
	code, err := runUnix(cmd, output)
	if runtime.GOOS == "linux" && errors.Is(err, ErrUnavailable) {
		return -1, errBubblewrap
	}
	return code, err
}

func runUnix(cmd *exec.Cmd, output *capture) (int, error) {
	r, w, err := os.Pipe()
	if err != nil {
		return -1, ErrUnavailable
	}
	defer r.Close()
	defer w.Close()
	cmd.Stdout, cmd.Stderr = w, w
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error { return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL) }
	if err := cmd.Start(); err != nil {
		return -1, ErrUnavailable
	}
	w.Close()
	// Wait for the leader independently of stdout: background programs may
	// keep the pipe open even after an otherwise successful shell exit.
	done := make(chan error, 1)
	go func() {
		err := cmd.Wait()
		_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
		done <- err
	}()
	var ready [1]byte
	_, readErr := io.ReadFull(r, ready[:])
	_, copyErr := io.Copy(output, r)
	err = <-done
	var exit *exec.ExitError
	if readErr != nil || copyErr != nil || ready[0] != 1 || (err != nil && !errors.As(err, &exit)) {
		return -1, ErrUnavailable
	}
	return cmd.ProcessState.ExitCode(), nil
}
