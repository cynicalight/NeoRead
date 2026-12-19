package main

import (
	"context"
	"errors"
	"io"
	"os"
	"strings"
	"testing"
	"time"
)

func TestSecretInputCancellation(t *testing.T) {
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	defer w.Close()
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	done := make(chan error, 1)
	go func() {
		_, err := readInput(ctx, r, false)
		done <- err
	}()
	if _, err := io.WriteString(w, "incomplete"); err != nil {
		t.Fatal(err)
	}
	cancel()
	select {
	case err := <-done:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("partial secret accepted: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("cancellation waited for stdin EOF")
	}
}

func TestSecretInputLine(t *testing.T) {
	for _, line := range []string{"", "unfinished", strings.Repeat("x", 8195) + "\n"} {
		if _, err := readInputBytes(strings.NewReader(line), true); err == nil {
			t.Fatal("accepted incomplete terminal line")
		}
	}
	for _, line := range []string{"synthetic\n", "synthetic\r\n"} {
		if got, err := readInputBytes(strings.NewReader(line), true); err != nil || strings.TrimSpace(string(got)) != "synthetic" {
			t.Fatalf("completed terminal line rejected: %v", err)
		}
	}
	if got, err := readInputBytes(strings.NewReader("synthetic"), false); err != nil || string(got) != "synthetic" {
		t.Fatalf("pipe without newline rejected: %v", err)
	}
}
