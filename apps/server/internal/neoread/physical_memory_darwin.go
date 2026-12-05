package neoread

import "golang.org/x/sys/unix"

// Zero means unknown.
func physicalMemoryBytes() uint64 {
	n, err := unix.SysctlUint64("hw.memsize")
	if err != nil {
		return 0
	}
	return n
}
