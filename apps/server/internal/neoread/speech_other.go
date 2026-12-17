//go:build !darwin && !windows

package neoread

import (
	"context"
	"errors"
)

func systemSpeech(context.Context, string, string) ([]byte, error) {
	return nil, errors.ErrUnsupported
}
