//go:build !darwin && !linux && !windows

package neoread

import (
	"errors"
	"os"
)

func renameObsidianNoteImageNoReplace(_ *os.File, _, _ string) error {
	return errors.ErrUnsupported
}
