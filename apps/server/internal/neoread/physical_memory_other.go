//go:build !darwin && !windows

package neoread

// Zero means unknown; unknown machines keep the default parse concurrency.
func physicalMemoryBytes() uint64 { return 0 }
