package neoread

import (
	"os"
	"unsafe"

	"golang.org/x/sys/windows"
)

func renameObsidianNoteImageNoReplace(dir *os.File, from, to string) error {
	oldName, err := windows.NewNTUnicodeString(from)
	if err != nil {
		return err
	}
	dirHandle := windows.Handle(dir.Fd())
	attrs := windows.OBJECT_ATTRIBUTES{
		Length:        uint32(unsafe.Sizeof(windows.OBJECT_ATTRIBUTES{})),
		RootDirectory: dirHandle,
		ObjectName:    oldName,
		Attributes:    windows.OBJ_CASE_INSENSITIVE,
	}
	var file windows.Handle
	if err := windows.NtCreateFile(&file, windows.DELETE|windows.SYNCHRONIZE, &attrs,
		&windows.IO_STATUS_BLOCK{}, nil, 0, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE,
		windows.FILE_OPEN, windows.FILE_OPEN_REPARSE_POINT|windows.FILE_SYNCHRONOUS_IO_NONALERT, 0, 0); err != nil {
		return err
	}
	defer windows.CloseHandle(file)

	// Use the original FILE_RENAME_INFORMATION layout, also supported on FAT.
	// Both paths stay relative to the open assets directory handle.
	info := struct {
		ReplaceIfExists bool
		RootDirectory   windows.Handle
		FileNameLength  uint32
		FileName        [windows.MAX_PATH]uint16
	}{RootDirectory: dirHandle}
	newName, err := windows.UTF16FromString(to)
	if err != nil || len(newName) > len(info.FileName) {
		return os.ErrInvalid
	}
	copy(info.FileName[:], newName)
	info.FileNameLength = uint32((len(newName) - 1) * 2)
	err = windows.NtSetInformationFile(file, &windows.IO_STATUS_BLOCK{}, (*byte)(unsafe.Pointer(&info)),
		uint32(unsafe.Sizeof(info)), windows.FileRenameInformation)
	if status, ok := err.(windows.NTStatus); ok {
		return status.Errno()
	}
	return err
}
