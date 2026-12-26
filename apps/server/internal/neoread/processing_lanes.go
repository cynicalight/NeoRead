package neoread

// A layout process peaks near 1 GB on a typical paper and uses about two cores.
// Two parses halve batch import time; smaller machines keep one so Electron,
// formula conversion and the book layout lane still have room.
const parallelParseMinMemory = 12 << 30

const defaultDocumentConcurrency = 2
const maxDocumentConcurrency = 5

func (s *Server) documentConcurrency() int {
	var n int
	err := s.Store.DB.QueryRow(`SELECT json_extract(value,'$.documentTranslationConcurrency') FROM settings WHERE key='neoread'`).Scan(&n)
	if err != nil || n < 1 || n > maxDocumentConcurrency {
		return defaultDocumentConcurrency
	}
	return n
}

// Each learning lane parses one document. The translation lane admits a
// configurable number of documents, each with its own text batch workers.
func processingLanes(memory uint64) []string {
	if memory != 0 && memory < parallelParseMinMemory {
		return []string{"learning", "translating"}
	}
	return []string{"learning", "learning", "translating"}
}
