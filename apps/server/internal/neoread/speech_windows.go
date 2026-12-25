package neoread

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os/exec"
	"path/filepath"
	"syscall"

	"golang.org/x/sys/windows"
)

const windowsSpeechScript = `
$ErrorActionPreference = 'Stop'
$reader = [IO.StreamReader]::new([Console]::OpenStandardInput(), [Text.Encoding]::UTF8)
$request = ConvertFrom-Json -InputObject $reader.ReadToEnd()
Add-Type -AssemblyName System.Speech
$speaker = [System.Speech.Synthesis.SpeechSynthesizer]::new()
$audio = [IO.MemoryStream]::new()
try {
    $voices = $speaker.GetInstalledVoices() | Where-Object Enabled | ForEach-Object VoiceInfo
    if ($request.voice) {
        $voice = $voices | Where-Object Name -eq $request.voice | Select-Object -First 1
        if (!$voice) { throw 'Voice unavailable' }
    } else {
        $voice = $voices | Where-Object { $_.Culture.TwoLetterISOLanguageName -eq $request.language } | Select-Object -First 1
    }
    if ($voice) { $speaker.SelectVoice($voice.Name) }
    $speaker.SetOutputToWaveStream($audio)
    $speaker.Speak([string]$request.text)
    $speaker.SetOutputToNull()
    if ($audio.Length -gt $request.limit) { throw 'Audio too large' }
    $audio.WriteTo([Console]::OpenStandardOutput())
} finally {
    $speaker.Dispose()
    $audio.Dispose()
}`

func systemSpeech(ctx context.Context, voice, text string) ([]byte, error) {
	system, err := windows.GetSystemDirectory()
	if err != nil {
		return nil, err
	}
	payload, err := json.Marshal(map[string]any{"voice": voice, "text": text, "language": speechLanguage(text), "limit": maxSpeechAudio})
	if err != nil {
		return nil, err
	}
	shell := filepath.Join(system, "WindowsPowerShell", "v1.0", "powershell.exe")
	command := exec.CommandContext(ctx, shell, "-NoProfile", "-NonInteractive", "-Command", windowsSpeechScript)
	command.SysProcAttr = &syscall.SysProcAttr{CreationFlags: windows.CREATE_NO_WINDOW}
	command.Stdin = bytes.NewReader(payload)
	var audio bytes.Buffer
	command.Stdout = &audio
	if err := command.Run(); err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, err
	}
	wave := audio.Bytes()
	if len(wave) <= 44 || string(wave[:4]) != "RIFF" || string(wave[8:12]) != "WAVE" {
		return nil, errors.New("invalid Windows speech audio")
	}
	return wave, nil
}
