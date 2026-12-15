package workspaceshell

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
)

// No general file, Mach service, signal or local IPC grants. Deny all
// three ways to leave the process group (including spawn attributes).
const seatbelt = `(version 1)
(deny default (with no-log))
(allow process-fork)
(allow sysctl-read (sysctl-name-prefix "hw.") (sysctl-name-prefix "kern.os"))
(allow process-info* signal (target self))
(allow syscall-unix)
(deny syscall-unix (syscall-number 82) (syscall-number 147) (syscall-number 244))
(define runtime (require-any
  (subpath "/bin") (subpath "/usr/bin") (subpath "/usr/lib")
  (subpath "/usr/share/locale") (subpath "/usr/share/zoneinfo")
  (subpath "/System/Library")
  (subpath "/Library/Developer/CommandLineTools/Library/Frameworks/Python3.framework")
  (subpath "/Applications/Xcode.app/Contents/Developer/Library/Frameworks/Python3.framework")))
(define private (require-any (subpath (param "WORK")) (subpath (param "TMP"))))
(allow process-exec file-map-executable file-read* runtime private)
(allow file-write* (subpath (param "TMP")))
(if (string=? (param "WRITE") "yes") (allow file-write* (subpath (param "WORK"))))
(allow network-outbound (remote ip "*:*"))
; Darwin's resolver uses both the DNS configuration service and DNS-SD.
; Match the socket as a pathname, including the /var alias on older macOS.
(allow network-outbound (literal "/private/var/run/mDNSResponder") (literal "/var/run/mDNSResponder"))
(allow mach-lookup
  (global-name "com.apple.system.opendirectoryd.libinfo")
  (global-name "com.apple.SystemConfiguration.configd")
  (global-name "com.apple.SystemConfiguration.DNSConfiguration")
  (global-name "com.apple.dnssd.service")
  (global-name "com.apple.trustd.agent")
  (global-name "com.apple.trustd"))
(allow file-read* (literal "/private/etc/hosts") (literal "/private/etc/resolv.conf")
  (literal "/private/etc/services") (literal "/private/etc/ssl/cert.pem")
  (literal "/private/var/run/resolv.conf"))
(deny file-write-unlink (literal (param "WORK")) (literal (param "TMP")))
(allow file-read-metadata (literal "/") (literal "/usr") (literal "/dev"))
(allow file-read-data (literal "/") (literal "/private/etc/ssl/openssl.cnf"))
(deny process-exec (literal "/usr/bin/python3"))
(allow file-read* (literal "/dev/urandom") (literal "/dev/random") (literal "/dev/zero"))
(allow file-read* file-write-data (literal "/dev/null"))`

func (policy Policy) sandboxCommand(ctx context.Context, workspace, tmp, command string) (*exec.Cmd, error) {
	write := "no"
	if policy.WorkspaceWrite {
		write = "yes"
	}
	cmd := exec.CommandContext(ctx, "/usr/bin/sandbox-exec", "-D", "WORK="+workspace, "-D", "TMP="+tmp, "-D", "WRITE="+write, "-p", seatbelt,
		"/bin/bash", "--noprofile", "--norc", "-c", shellScript, "bash")
	cmd.Dir = workspace
	cmd.Stdin = shellInput(command)
	cmd.Env = []string{"HOME=" + tmp, "TMPDIR=" + tmp, "LANG=en_US.UTF-8", "PYTHONNOUSERSITE=1", "SSL_CERT_FILE=/private/etc/ssl/cert.pem"}
	// Apple's python3 launcher uses posix_spawn. Point directly at the
	// installed interpreter rather than weakening the process-group policy.
	path := "/usr/bin:/bin"
	for _, developer := range []string{"/Library/Developer/CommandLineTools", "/Applications/Xcode.app/Contents/Developer"} {
		home, err := filepath.EvalSymlinks(filepath.Join(developer, "Library/Frameworks/Python3.framework/Versions/Current"))
		if err != nil {
			continue
		}
		python := filepath.Join(home, "Resources/Python.app/Contents/MacOS/Python")
		if _, err := os.Stat(python); err != nil {
			continue
		}
		bin := filepath.Join(tmp, "bin")
		if os.Mkdir(bin, 0700) != nil || os.Symlink(python, filepath.Join(bin, "python3")) != nil {
			return nil, ErrUnavailable
		}
		path = bin + ":" + path
		cmd.Env = append(cmd.Env, "PYTHONHOME="+home)
		break
	}
	cmd.Env = append(cmd.Env, "PATH="+path)
	return cmd, nil
}
