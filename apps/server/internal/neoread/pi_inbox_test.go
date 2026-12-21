package neoread

import (
	"context"
	"fmt"
	"io"
	"os"
	"strings"
	"testing"
	"time"
)

func TestPiRPCSlowConsumer(t *testing.T) {
	for _, outcome := range []string{"drain", "cancel", "shutdown"} {
		t.Run(outcome, func(t *testing.T) {
			ctx, stop := context.WithTimeout(t.Context(), 5*time.Second)
			defer stop()
			var wire strings.Builder
			for i := 1; i <= 600; i++ {
				method, id := "item/text/delta", ""
				switch i {
				case 301:
					method, id = "item/tool", "tool-id"
				case 501:
					method, id = "thread/checkpoint", "save-id"
				}
				fmt.Fprintf(&wire, `{"method":%q,"id":%q,"params":{"threadId":"a","turnId":"a","attemptId":"a","runId":"a","itemId":"i-%d","seq":%d,"text":"delta-%d"}}`+"\n", method, id, i, i, i)
			}
			wire.WriteString(`{"id":"a","result":{"threadId":"a","turnId":"a","attemptId":"a","runId":"a","itemId":"end","seq":601,"text":"first"}}
{"id":"b","result":{"threadId":"b","turnId":"b","attemptId":"b","runId":"b","itemId":"end","seq":1,"text":"second"}}
`)
			p := &piWorkerProcess{ctx: ctx, frames: newPiProcessReader(ctx, strings.NewReader(wire.String()), true)}
			p.rpc.routes = make(map[string]*piInbox)
			a := p.subscribe(piRoute{"a", "a", "a"})
			b := p.subscribe(piRoute{"b", "b", "b"})
			defer p.detach(b.piRoute, true)
			go p.dispatch()
			// B's terminal is behind the entire A burst on the same stdout.
			if e, err := p.next(ctx, b); err != nil || e.Type != "complete" || e.Text != "second" {
				t.Fatalf("sibling blocked or misrouted: %s %v", e.Text, err)
			}
			file := a.file
			if file == nil || a.bytes > piInboxBytes {
				t.Fatal("paused consumer did not spill within its memory budget")
			}
			switch outcome {
			case "drain":
				for i := 1; i <= 600; i++ {
					e, err := p.next(ctx, a)
					kind, id := "draft", ""
					switch i {
					case 301:
						kind, id = "tool", "tool-id"
					case 501:
						kind, id = "checkpoint", "save-id"
					}
					if err != nil || e.Seq != i || e.Type != kind || e.rpcID != id || e.Text != fmt.Sprintf("delta-%d", i) {
						t.Fatalf("lost/reordered event %d: %d %s %s %v", i, e.Seq, e.Type, e.rpcID, err)
					}
				}
				if e, err := p.next(ctx, a); err != nil || e.Type != "complete" || e.Seq != 601 || e.Text != "first" {
					t.Fatalf("bad terminal: %s %v", e.Type, err)
				}
				if _, ok, err := a.pop(); ok || err != nil || a.file != nil {
					t.Fatal("extra event or retained spool after completion")
				}
			case "cancel":
				turn, cancel := context.WithCancel(ctx)
				cancel()
				if _, err := p.next(turn, a); err != context.Canceled {
					t.Fatal(err)
				}
			case "shutdown":
				stop()
				if _, err := p.next(t.Context(), a); err != io.ErrUnexpectedEOF {
					t.Fatal(err)
				}
			}
			p.detach(a.piRoute, true)
			if _, err := file.Stat(); err == nil {
				t.Fatal("spool handle left open")
			}
			if _, err := os.Stat(file.Name()); !os.IsNotExist(err) {
				t.Fatal("spool left on disk")
			}
			<-p.frames.done
		})
	}
}
