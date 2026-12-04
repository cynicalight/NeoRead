package neoread

// A layout process peaks near 1 GB on a typical paper and uses about two cores.
// Two parses halve batch import time; smaller machines keep one so Electron,
// formula conversion and the book layout lane still have room.
const parallelParseMinMemory = 12 << 30

// One worker per entry. Claims serialize on processingMu and mark the row
// running, so parallel learning workers never take the same document.
func processingLanes(memory uint64) []string {
	if memory != 0 && memory < parallelParseMinMemory {
		return []string{"learning", "translating"}
	}
	return []string{"learning", "learning", "translating"}
}
