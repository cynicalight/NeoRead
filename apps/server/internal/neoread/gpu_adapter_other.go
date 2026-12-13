//go:build !windows

package neoread

// macOS: WebGPU uses Metal, where integrated GPUs run layout inference
// well. Linux never reaches this: gpuPlatform is false there.
func discreteGPU() (bool, []string) { return true, nil }
