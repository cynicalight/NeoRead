package neoread

import (
	"os"

	"golang.org/x/sys/windows"
)

var reOpenFile = windows.NewLazySystemDLL("kernel32.dll").NewProc("ReOpenFile")

func openAttachmentReader(root *os.Root, name string) (*os.File, error) {
	file, _, err := openWorkspaceArtifactPath(root, name)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	// os.Root shares delete access, unlike os.Open. Reopen the verified
	// object, not its path, so cleanup waits for the last reader to close.
	h, _, err := reOpenFile.Call(file.Fd(), windows.GENERIC_READ, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE, 0)
	if windows.Handle(h) == windows.InvalidHandle {
		return nil, err
	}
	return os.NewFile(h, file.Name()), nil
}
