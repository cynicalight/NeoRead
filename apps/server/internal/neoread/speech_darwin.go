package neoread

import (
	"context"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

func systemSpeech(ctx context.Context, voice, text string) ([]byte, error) {
	if voice == "" {
		voice = "Samantha"
		if speechLanguage(text) == "zh" {
			voice = "Tingting"
		}
	}
	dir, err := os.MkdirTemp("", "neoread-speech-*")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(dir)
	output := filepath.Join(dir, "speech.wav")
	command := exec.CommandContext(ctx, "/usr/bin/say", "-v", voice, "--file-format=WAVE", "--data-format=LEI16@22050", "-o", output)
	command.Stdin = strings.NewReader(strings.ReplaceAll(text, "[[", " "))
	if err := command.Run(); err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, err
	}
	file, err := os.Open(output)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	return io.ReadAll(io.LimitReader(file, maxSpeechAudio+1))
}
