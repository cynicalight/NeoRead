//go:build !darwin && !linux && !windows

package workspaceshell

import (
	"context"
	"os"
)

func OpenRegular(root *os.Root, name string) (*os.File, error) {
	return root.Open(name)
}

func (Policy) execute(context.Context, *os.Root, string, string, string, *capture) (int, error) {
	return -1, ErrUnavailable
}
