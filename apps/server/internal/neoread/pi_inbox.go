package neoread

import (
	"encoding/binary"
	"errors"
	"io"
	"log/slog"
	"os"
	"runtime"
	"sync"
)

// Keep the hot path in memory. Once an attempt spills, append every frame
// to the same private FIFO until caught up, including callbacks and replies.
// Nothing waits for the consumer while holding the shared routing lock.
const (
	piInboxBytes = 2 << 20
	piSpoolBytes = 512 << 20
)

type piQueuedEvent struct {
	event *piEvent
	size  int
}

type piInbox struct {
	piRoute
	mu            sync.Mutex
	ready         chan struct{}
	stop          func() bool
	closed        chan struct{}
	pending       []piQueuedEvent
	bytes         int
	file          *os.File
	read, written int64
	err           error
}

func (q *piInbox) push(event piEvent, line []byte) {
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.err != nil {
		return // detached or failed while dispatch was in flight
	}
	if q.file == nil && len(q.pending) < 256 && (q.bytes == 0 || q.bytes+len(line) <= piInboxBytes) {
		q.pending = append(q.pending, piQueuedEvent{&event, len(line)})
		q.bytes += len(line)
	} else if err := q.spill(line); err != nil {
		slog.Warn("pi.rpc.spool_failed", "attemptId", q.Attempt, "bytes", q.written, "phase", "write")
		q.err = err
	}
	select {
	case q.ready <- struct{}{}:
	default:
	}
}

func (q *piInbox) spill(line []byte) error {
	var header [8]byte
	size := int64(len(header) + len(line))
	if size > piSpoolBytes-q.written {
		return errors.New("pi inbox storage exhausted")
	}
	if q.file == nil {
		f, err := os.CreateTemp("", "neoread-rpc-*")
		if err != nil {
			return err
		}
		if runtime.GOOS != "windows" {
			if err := os.Remove(f.Name()); err != nil {
				_ = f.Close()
				return err
			}
		}
		q.file = f
	}
	binary.LittleEndian.PutUint64(header[:], uint64(len(line)))
	if _, err := q.file.Write(header[:]); err != nil {
		return err
	}
	if _, err := q.file.Write(line); err != nil {
		return err
	}
	q.written += size
	return nil
}

func (q *piInbox) pop() (piEvent, bool, error) {
	q.mu.Lock()
	if q.err != nil {
		err := q.err
		q.mu.Unlock()
		return piEvent{}, false, err
	}
	if len(q.pending) != 0 {
		first := q.pending[0]
		q.pending[0] = piQueuedEvent{}
		q.pending = q.pending[1:]
		q.bytes -= first.size
		q.mu.Unlock()
		return *first.event, true, nil
	}
	if q.file == nil {
		q.mu.Unlock()
		return piEvent{}, false, nil
	}
	line, err := q.readLine()
	if err != nil {
		slog.Warn("pi.rpc.spool_failed", "attemptId", q.Attempt, "bytes", q.written, "phase", "read")
		q.err = io.ErrUnexpectedEOF
	}
	q.mu.Unlock()
	if err != nil {
		return piEvent{}, false, io.ErrUnexpectedEOF
	}
	e, err := decodePiFrame(line)
	return e, true, err
}

func (q *piInbox) readLine() ([]byte, error) {
	var header [8]byte
	if _, err := q.file.ReadAt(header[:], q.read); err != nil {
		return nil, err
	}
	q.read += int64(len(header))
	n := binary.LittleEndian.Uint64(header[:])
	if n > uint64(q.written-q.read) {
		return nil, io.ErrUnexpectedEOF
	}
	line := make([]byte, n)
	if _, err := q.file.ReadAt(line, q.read); err != nil {
		return nil, err
	}
	q.read += int64(n)
	if q.read == q.written {
		q.release()
	}
	return line, nil
}

func (q *piInbox) release() {
	if q.file != nil {
		_ = q.file.Close()
		if runtime.GOOS == "windows" {
			_ = os.Remove(q.file.Name())
		}
		q.file, q.read, q.written = nil, 0, 0
	}
}

func (q *piInbox) close() {
	q.mu.Lock()
	defer q.mu.Unlock()
	q.err = io.ErrClosedPipe
	q.pending = nil
	q.release()
	close(q.ready)
	close(q.closed)
}
