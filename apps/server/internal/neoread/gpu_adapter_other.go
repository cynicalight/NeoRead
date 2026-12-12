//go:build !windows

package neoread

// WebGPU uses Metal on macOS, where integrated GPUs run layout inference
// well, and is not enabled elsewhere.
func discreteGPU() (bool, []string) { return true, nil }
