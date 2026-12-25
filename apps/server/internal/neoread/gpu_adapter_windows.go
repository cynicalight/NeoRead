package neoread

import (
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	createDXGIFactory1 = windows.NewLazySystemDLL("dxgi.dll").NewProc("CreateDXGIFactory1")
	d3d12CreateDevice  = windows.NewLazySystemDLL("d3d12.dll").NewProc("D3D12CreateDevice")
)

// {770aae78-f26f-4dba-a829-253c83d1b387}
var iidDXGIFactory1 = windows.GUID{Data1: 0x770aae78, Data2: 0xf26f, Data3: 0x4dba, Data4: [8]byte{0xa8, 0x29, 0x25, 0x3c, 0x83, 0xd1, 0xb3, 0x87}}

// {189819f1-1db6-4b57-be54-1821339b85f7}
var iidD3D12Device = windows.GUID{Data1: 0x189819f1, Data2: 0x1db6, Data3: 0x4b57, Data4: [8]byte{0xbe, 0x54, 0x18, 0x21, 0x33, 0x9b, 0x85, 0xf7}}

const (
	dxgiErrorNotFound        = 0x887A0002
	dxgiAdapterFlagSoftware  = 2
	d3dFeatureLevel11_0      = 0xb000
	d3d12FeatureArchitecture = 1
	// COM vtable slots: IUnknown::Release, IDXGIFactory1::EnumAdapters1,
	// IDXGIAdapter1::GetDesc1, ID3D12Device::CheckFeatureSupport.
	vtblRelease             = 2
	vtblEnumAdapters1       = 12
	vtblGetDesc1            = 10
	vtblCheckFeatureSupport = 13
)

// DXGI_ADAPTER_DESC1
type dxgiAdapterDesc1 struct {
	description                                                     [128]uint16
	vendorID, deviceID, subSysID, revision                          uint32
	dedicatedVideoMemory, dedicatedSystemMemory, sharedSystemMemory uintptr
	luidLow                                                         uint32
	luidHigh                                                        int32
	flags                                                           uint32
}

// D3D12_FEATURE_DATA_ARCHITECTURE
type d3d12Architecture struct {
	nodeIndex, tileBasedRenderer, uma, cacheCoherentUMA int32
}

// comCall passes pointers as uintptr, so callers' out-parameters (&adapter,
// &desc) must stay at a fixed address until the COM method returns. The
// directive moves them to the heap and keeps them alive for the call, as it
// does for syscall.SyscallN; without it a stack growth inside comCall could
// move them and COM would write into the freed old stack.
//
//go:uintptrescapes
func comCall(object unsafe.Pointer, slot int, args ...uintptr) uintptr {
	vtbl := *(*unsafe.Pointer)(object)
	method := *(*uintptr)(unsafe.Add(vtbl, uintptr(slot)*unsafe.Sizeof(uintptr(0))))
	ret, _, _ := syscall.SyscallN(method, append([]uintptr{uintptr(object)}, args...)...)
	return ret
}

// d3d12Discrete reports an adapter with memory of its own: UMA is false in
// D3D12_FEATURE_DATA_ARCHITECTURE. Dawn tells discrete from integrated GPUs
// by the same flag. Any failure counts as not discrete.
func d3d12Discrete(adapter unsafe.Pointer) bool {
	if d3d12CreateDevice.Find() != nil {
		return false
	}
	var device unsafe.Pointer
	if hr, _, _ := d3d12CreateDevice.Call(uintptr(adapter), d3dFeatureLevel11_0, uintptr(unsafe.Pointer(&iidD3D12Device)), uintptr(unsafe.Pointer(&device))); hr != 0 || device == nil {
		return false
	}
	defer comCall(device, vtblRelease)
	var arch d3d12Architecture
	if comCall(device, vtblCheckFeatureSupport, d3d12FeatureArchitecture, uintptr(unsafe.Pointer(&arch)), unsafe.Sizeof(arch)) != 0 {
		return false
	}
	return arch.uma == 0
}

// discreteGPU reports whether DXGI lists a hardware adapter with its own
// memory, and the names of all adapters for diagnostics. Integrated GPUs and
// the software WARP adapter do not count, nor does an adapter that cannot be
// checked: WebGPU layout inference has hung on integrated GPUs, and CPU is
// the safe default when the answer is unknown.
func discreteGPU() (found bool, adapters []string) {
	if createDXGIFactory1.Find() != nil {
		return false, nil
	}
	var factory unsafe.Pointer
	if hr, _, _ := createDXGIFactory1.Call(uintptr(unsafe.Pointer(&iidDXGIFactory1)), uintptr(unsafe.Pointer(&factory))); hr != 0 {
		return false, nil
	}
	defer comCall(factory, vtblRelease)
	for i := uintptr(0); ; i++ {
		var adapter unsafe.Pointer
		hr := uint32(comCall(factory, vtblEnumAdapters1, i, uintptr(unsafe.Pointer(&adapter))))
		if hr == dxgiErrorNotFound {
			return found, adapters
		}
		if hr != 0 {
			return false, adapters
		}
		var desc dxgiAdapterDesc1
		if comCall(adapter, vtblGetDesc1, uintptr(unsafe.Pointer(&desc))) == 0 {
			adapters = append(adapters, windows.UTF16ToString(desc.description[:]))
			if desc.flags&dxgiAdapterFlagSoftware == 0 && !found {
				found = d3d12Discrete(adapter)
			}
		}
		comCall(adapter, vtblRelease)
	}
}
